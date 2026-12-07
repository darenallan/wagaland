package server

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/darenallan/wagaland/vinbet/payout-relay/internal/journal"
	"github.com/darenallan/wagaland/vinbet/payout-relay/internal/order"
	"github.com/darenallan/wagaland/vinbet/payout-relay/internal/saspay"
)

// Provider est ce que le relais demande à SasPay (satisfait par *saspay.Client ; faux dans les tests).
type Provider interface {
	Initialize(ctx context.Context, r saspay.InitRequest) saspay.Result
	Verify(ctx context.Context, payoutID string) (saspay.Verified, error)
}

// Deps regroupe tout ce que les routes de payout utilisent.
type Deps struct {
	Logger      *slog.Logger
	HMACKey     []byte
	Rules       order.Rules
	EmailDomain string
	Paused      bool
	Journal     *journal.Journal
	Provider    Provider
	Now         func() time.Time
}

const (
	headerTimestamp = "X-Order-Timestamp"
	headerSignature = "X-Order-Signature"
)

type payouts struct {
	Deps
	locks sync.Map // orderId → *sync.Mutex : un seul appel SasPay à la fois pour un même ordre
}

func (p *payouts) lock(orderID string) func() {
	m, _ := p.locks.LoadOrStore(orderID, &sync.Mutex{})
	mu := m.(*sync.Mutex)
	mu.Lock()
	return mu.Unlock
}

// readSigned lit le corps (≤ 4 Kio) et authentifie la requête AVANT d'en interpréter le contenu.
// En cas d'échec la réponse est déjà écrite et ok vaut false.
func (p *payouts) readSigned(w http.ResponseWriter, r *http.Request) (body []byte, ok bool) {
	if ct := r.Header.Get("Content-Type"); !strings.HasPrefix(strings.ToLower(ct), "application/json") {
		writeJSON(w, http.StatusUnsupportedMediaType, map[string]string{"error": "unsupported_media_type"})
		return nil, false
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, order.MaxBodyBytes))
	if err != nil {
		writeJSON(w, http.StatusRequestEntityTooLarge, map[string]string{"error": "payload_too_large"})
		return nil, false
	}
	err = order.VerifySignature(p.HMACKey, r.Header.Get(headerTimestamp), r.Header.Get(headerSignature), body, p.Now())
	if err != nil {
		p.Logger.Warn("order.unauthorized", "reason", err.Error())
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return nil, false
	}
	return body, true
}

type payoutResponse struct {
	Outcome  string `json:"outcome"`
	PayoutID string `json:"payoutId,omitempty"`
	Code     string `json:"code,omitempty"`
}

// create : POST /v1/payouts.
func (p *payouts) create(w http.ResponseWriter, r *http.Request) {
	if p.Paused {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "paused"})
		return
	}
	body, ok := p.readSigned(w, r)
	if !ok {
		return
	}
	o, err := order.Parse(body)
	if err == nil {
		err = o.Validate(p.Rules, p.Now())
	}
	if err != nil {
		p.Logger.Warn("order.invalid", "reason", err.Error())
		writeJSON(w, http.StatusUnprocessableEntity, map[string]string{"error": "invalid_order", "reason": err.Error()})
		return
	}
	log := p.Logger.With("orderId", o.OrderID, "network", o.Network, "msisdn", order.MaskMSISDN(o.MSISDN), "amount", o.Amount)

	unlock := p.lock(o.OrderID)
	defer unlock()

	entry, seen := p.Journal.Get(o.OrderID)
	switch {
	case seen && entry.State == journal.StateAccepted:
		log.Info("order.replayed", "state", entry.State)
		writeJSON(w, http.StatusOK, payoutResponse{Outcome: "accepted", PayoutID: entry.PayoutID})
		return
	case seen && entry.State == journal.StateRejected:
		log.Info("order.replayed", "state", entry.State)
		writeJSON(w, http.StatusOK, payoutResponse{Outcome: "rejected", Code: entry.Code})
		return
	case !seen:
		if err := p.Journal.Begin(o.OrderID, o.Amount); err != nil {
			if errors.Is(err, journal.ErrDailyCap) {
				log.Warn("order.daily_cap")
				writeJSON(w, http.StatusUnprocessableEntity, map[string]string{"error": "invalid_order", "reason": "daily_cap"})
				return
			}
			// Journal illisible ou disque plein : on ne paie JAMAIS sans trace durable.
			log.Error("journal.write_failed")
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "journal_unavailable"})
			return
		}
	}

	res := p.Provider.Initialize(r.Context(), saspay.InitRequest{
		OrderID: o.OrderID,
		Country: o.Country,
		Network: o.Network,
		MSISDN:  o.MSISDN,
		Amount:  o.Amount,
		Email:   "w-" + strings.ReplaceAll(o.OrderID, "-", "") + "@" + p.EmailDomain,
	})
	switch res.Kind {
	case saspay.Accepted:
		if err := p.Journal.Finish(o.OrderID, journal.StateAccepted, res.PayoutID, ""); err != nil {
			log.Error("journal.finish_failed") // l'ordre reste « sending » : un rejeu renverra le même payout (idempotence)
		}
		log.Info("order.accepted")
		writeJSON(w, http.StatusOK, payoutResponse{Outcome: "accepted", PayoutID: res.PayoutID})
	case saspay.Rejected:
		if err := p.Journal.Finish(o.OrderID, journal.StateRejected, "", res.Code); err != nil {
			log.Error("journal.finish_failed")
		}
		log.Warn("order.rejected", "code", res.Code)
		writeJSON(w, http.StatusOK, payoutResponse{Outcome: "rejected", Code: res.Code})
	default:
		log.Warn("order.unknown", "code", res.Code)
		writeJSON(w, http.StatusOK, payoutResponse{Outcome: "unknown", Code: res.Code})
	}
}

type verifyRequest struct {
	PayoutID string `json:"payoutId"`
}

type verifyResponse struct {
	Outcome         string `json:"outcome,omitempty"`
	ProviderStatus  string `json:"providerStatus,omitempty"`
	NetAmount       *int64 `json:"netAmount"`
	RequestedAmount *int64 `json:"requestedAmount"`
	Currency        string `json:"currency,omitempty"`
	FlowDirection   string `json:"flowDirection,omitempty"`
}

// verify : POST /v1/payouts/verify — la clé PAYOUT ne quitte jamais le relais (décision W-4).
func (p *payouts) verify(w http.ResponseWriter, r *http.Request) {
	body, ok := p.readSigned(w, r)
	if !ok {
		return
	}
	var req verifyRequest
	dec := json.NewDecoder(strings.NewReader(string(body)))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&req); err != nil || req.PayoutID == "" {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]string{"error": "invalid_order", "reason": "bad_order"})
		return
	}
	v, err := p.Provider.Verify(r.Context(), req.PayoutID)
	if err != nil {
		p.Logger.Warn("verify.unknown", "payoutId", req.PayoutID)
		writeJSON(w, http.StatusOK, verifyResponse{Outcome: "unknown"})
		return
	}
	writeJSON(w, http.StatusOK, verifyResponse{
		ProviderStatus: v.Status, NetAmount: v.NetAmount, RequestedAmount: v.RequestedAmount,
		Currency: v.Currency, FlowDirection: v.FlowDirection,
	})
}
