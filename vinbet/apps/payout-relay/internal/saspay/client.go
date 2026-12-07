// Package saspay est le client minimal des routes de payout (doc 08 §§ 21 et 22). Il ne connaît que
// `POST /payouts/initialize/` et `GET /payouts/{id}/verify/`, ne suit aucune redirection et ne
// journalise jamais la clé, les corps ni les numéros.
package saspay

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Délais d'appel (doc 08 § 16).
const (
	InitTimeout   = 20 * time.Second
	VerifyTimeout = 10 * time.Second
	maxBody       = 64 << 10
)

// Kind classe la réponse à l'initialisation d'un payout (doc 08 § 22).
type Kind string

const (
	// Accepted : SasPay a créé le payout.
	Accepted Kind = "accepted"
	// Rejected : refus DÉFINITIF, aucun payout n'existe.
	Rejected Kind = "rejected"
	// Unknown : incertain ou problème d'exploitation ; on ne conclut rien.
	Unknown Kind = "unknown"
)

// Result est le verdict de `Initialize`.
type Result struct {
	Kind     Kind
	PayoutID string
	Code     string // code d'erreur SasPay (rejet, ou cause d'incertitude)
}

// InitRequest : ce dont SasPay a besoin pour un payout en XOF.
type InitRequest struct {
	OrderID string // = Idempotency-Key
	Country string
	Network string
	MSISDN  string // E.164 avec « + »
	Amount  int64
	Email   string
}

// Verified est la vérification d'un payout ; les montants sont nil s'ils ne sont pas des entiers XOF.
type Verified struct {
	Status          string
	NetAmount       *int64
	RequestedAmount *int64
	Currency        string
	FlowDirection   string
}

// Client appelle SasPay avec la clé PAYOUT.
type Client struct {
	base string
	key  string
	http *http.Client
}

// New construit un client ; aucune redirection n'est suivie (une 3xx est une incertitude).
func New(baseURL, payoutKey string, transport http.RoundTripper) *Client {
	return &Client{
		base: strings.TrimRight(baseURL, "/"),
		key:  payoutKey,
		http: &http.Client{
			Transport:     transport,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
}

var uuidRe = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// operationalCodes : refus qui ne tiennent pas à la demande mais à l'exploitation (doc 08 § 22).
var operationalCodes = map[string]bool{
	"ip_not_whitelisted": true, "payout_not_enabled": true, "wallet_frozen": true, "no_route_available": true,
}

func decimal(n int64) string { return strconv.FormatInt(n, 10) + ".00" }

// Initialize crée le payout avec `Idempotency-Key = OrderID` : rejouable sans risque de doublon.
func (c *Client) Initialize(ctx context.Context, r InitRequest) Result {
	body, _ := json.Marshal(map[string]any{
		"amount":          decimal(r.Amount),
		"currency":        "XOF",
		"country":         r.Country,
		"description":     "Retrait VinBet",
		"customer":        map[string]string{"email": r.Email, "phone": r.MSISDN},
		"method":          r.Network,
		"recipient":       map[string]string{"msisdn": r.MSISDN},
		"metadata":        map[string]string{"withdrawal_id": r.OrderID},
		"fee_charge_mode": "DEDUCTED",
	})
	ctx, cancel := context.WithTimeout(ctx, InitTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.base+"/payouts/initialize/", bytes.NewReader(body))
	if err != nil {
		return Result{Kind: Unknown, Code: "request_build"}
	}
	req.Header.Set("Authorization", "Bearer "+c.key)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", r.OrderID)

	status, data, err := c.do(req)
	if err != nil {
		return Result{Kind: Unknown, Code: "transport"}
	}
	obj := unwrap(data)
	code, _ := obj["code"].(string)
	switch {
	case status == http.StatusOK || status == http.StatusCreated:
		id, _ := obj["id"].(string)
		if !uuidRe.MatchString(id) {
			return Result{Kind: Unknown, Code: "invalid_response"}
		}
		return Result{Kind: Accepted, PayoutID: id}
	case status == http.StatusUnauthorized, status == http.StatusForbidden, status == http.StatusRequestTimeout,
		status == http.StatusConflict, status == http.StatusTooManyRequests, status >= 500, status >= 300 && status < 400:
		return Result{Kind: Unknown, Code: safeCode(code, status)}
	case status >= 400 && status < 500:
		if operationalCodes[code] {
			return Result{Kind: Unknown, Code: code}
		}
		return Result{Kind: Rejected, Code: safeCode(code, status)}
	default:
		return Result{Kind: Unknown, Code: safeCode(code, status)}
	}
}

// Verify lit l'état réel d'un payout.
func (c *Client) Verify(ctx context.Context, payoutID string) (Verified, error) {
	if !uuidRe.MatchString(payoutID) {
		return Verified{}, errors.New("identifiant de payout invalide")
	}
	ctx, cancel := context.WithTimeout(ctx, VerifyTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.base+"/payouts/"+payoutID+"/verify/", nil)
	if err != nil {
		return Verified{}, err
	}
	req.Header.Set("Authorization", "Bearer "+c.key)
	status, data, err := c.do(req)
	if err != nil {
		return Verified{}, err
	}
	if status != http.StatusOK {
		return Verified{}, fmt.Errorf("verify : statut %d", status)
	}
	obj := unwrap(data)
	id, _ := obj["id"].(string)
	if id != payoutID {
		return Verified{}, errors.New("verify : identifiant différent")
	}
	v := Verified{}
	v.Status, _ = obj["status"].(string)
	v.Currency, _ = obj["currency"].(string)
	v.FlowDirection, _ = obj["flow_direction"].(string)
	v.RequestedAmount = wholeXOF(obj["requested_amount"])
	v.NetAmount = wholeXOF(obj["net_amount"])
	return v, nil
}

func (c *Client) do(req *http.Request) (int, map[string]any, error) {
	resp, err := c.http.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxBody))
	if err != nil {
		return 0, nil, err
	}
	var data map[string]any
	_ = json.Unmarshal(raw, &data) // un corps illisible reste une réponse : seul le statut compte
	return resp.StatusCode, data, nil
}

// unwrap accepte l'enveloppe plate et l'enveloppe { success, data } (incohérence connue de la doc SasPay).
func unwrap(data map[string]any) map[string]any {
	if inner, ok := data["data"].(map[string]any); ok {
		return inner
	}
	if data == nil {
		return map[string]any{}
	}
	return data
}

var codeRe = regexp.MustCompile(`^[a-z0-9_]{1,60}$`)

// safeCode ne renvoie qu'un code d'erreur court et sûr (jamais un texte libre de SasPay).
func safeCode(code string, status int) string {
	if codeRe.MatchString(code) {
		return code
	}
	return "http_" + strconv.Itoa(status)
}

// wholeXOF convertit « 5000.00 » en 5000 ; toute partie décimale non nulle, ou valeur absente → nil.
func wholeXOF(v any) *int64 {
	s, ok := v.(string)
	if !ok {
		return nil
	}
	whole, frac, _ := strings.Cut(s, ".")
	if strings.Trim(frac, "0") != "" {
		return nil
	}
	n, err := strconv.ParseInt(whole, 10, 64)
	if err != nil {
		return nil
	}
	return &n
}
