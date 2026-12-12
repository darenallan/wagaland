// Package order décode, authentifie et valide les ordres de payout signés par le Worker
// (doc 08 § 21). Rien n'est exécuté avant que la signature, l'horodatage et les règles aient passé.
package order

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"regexp"
	"strconv"
	"time"
)

// SignatureTolerance est l'écart d'horloge maximal toléré entre le Worker et le relais.
const SignatureTolerance = 120 * time.Second

// MaxValidity est la durée de vie maximale d'un ordre (expiresAt − issuedAt).
const MaxValidity = 10 * time.Minute

// MaxBodyBytes borne le corps accepté (un ordre fait ~300 octets).
const MaxBodyBytes = 4 << 10

// Erreurs : leurs messages sont des codes stables, jamais des valeurs de l'ordre (pas de fuite de numéro).
var (
	ErrBadSignature = errors.New("bad_signature")
	ErrBadTimestamp = errors.New("bad_timestamp")
	ErrBadOrder     = errors.New("bad_order")
	ErrExpired      = errors.New("expired")
	ErrCountry      = errors.New("country_not_allowed")
	ErrNetwork      = errors.New("network_not_in_country")
	ErrAmount       = errors.New("amount_invalid")
	ErrMSISDN       = errors.New("msisdn_invalid")
	ErrCurrency     = errors.New("currency_invalid")
)

// Order est l'ordre signé par le Worker. Les montants sont des entiers XOF (jamais de flottant).
type Order struct {
	OrderID   string `json:"orderId"`
	Country   string `json:"country"`
	Network   string `json:"network"`
	MSISDN    string `json:"msisdn"`
	Amount    int64  `json:"amount"`
	Currency  string `json:"currency"`
	IssuedAt  int64  `json:"issuedAt"`
	ExpiresAt int64  `json:"expiresAt"`
}

// Rules regroupe les plafonds et listes configurés sur le VPS (indépendants du Worker, DF-18).
type Rules struct {
	AllowedCountries []string
	MaxOrderAmount   int64
}

var (
	uuidRe   = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	msisdnRe = regexp.MustCompile(`^\+[1-9][0-9]{7,14}$`)
)

// networks : table fermée des réseaux par pays. Copie de packages/shared/src/countries.ts, dont un test
// vérifie l'égalité (countries_sync_test.go) : aucune liste ne dérive sans que la CI le voie.
var networks = map[string][]string{
	"BF": {"orange_bf", "moov_bf"},
	"CI": {"orange_ci", "mtn_ci", "moov_ci", "wave_ci"},
	"BJ": {"mtn_bj", "moov_bj", "celtiis_bj"},
	"TG": {"togocel", "moov_tg"},
	"SN": {"orange_sn", "wave_sn", "freemoney_sn", "wizall_sn"},
	"ML": {"orange_ml", "moov_ml", "mobi_cash_ml"},
	"NE": {"airtel_ne"},
}

// callingCodes : indicatif de chaque pays (le numéro du bénéficiaire doit être de ce pays).
var callingCodes = map[string]string{
	"BF": "+226", "CI": "+225", "BJ": "+229", "TG": "+228", "SN": "+221", "ML": "+223", "NE": "+227",
}

// Networks expose la table (lecture seule) pour les tests de synchronisation.
func Networks() map[string][]string {
	out := make(map[string][]string, len(networks))
	for k, v := range networks {
		out[k] = append([]string(nil), v...)
	}
	return out
}

// Sign calcule la signature attendue : hex(HMAC-SHA256(clé, "{timestamp}.{corps brut}")).
func Sign(key []byte, timestamp string, body []byte) string {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(timestamp))
	mac.Write([]byte("."))
	mac.Write(body)
	return hex.EncodeToString(mac.Sum(nil))
}

// VerifySignature authentifie le corps brut AVANT toute lecture de son contenu : horodatage dans la
// tolérance (passé et futur), signature comparée en temps constant.
func VerifySignature(key []byte, timestamp, signature string, body []byte, now time.Time) error {
	sec, err := strconv.ParseInt(timestamp, 10, 64)
	if err != nil {
		return ErrBadTimestamp
	}
	skew := now.Sub(time.Unix(sec, 0))
	if skew < 0 {
		skew = -skew
	}
	if skew > SignatureTolerance {
		return ErrBadTimestamp
	}
	got, err := hex.DecodeString(signature)
	if err != nil {
		return ErrBadSignature
	}
	want, _ := hex.DecodeString(Sign(key, timestamp, body))
	if !hmac.Equal(got, want) {
		return ErrBadSignature
	}
	return nil
}

// Parse décode un ordre : un seul objet JSON, aucun champ inconnu, aucun reste.
func Parse(body []byte) (Order, error) {
	var o Order
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&o); err != nil {
		return Order{}, ErrBadOrder
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return Order{}, ErrBadOrder
	}
	return o, nil
}

// Validate applique les règles du relais (doc 08 § 21) ; l'ordre est supposé authentifié.
func (o Order) Validate(rules Rules, now time.Time) error {
	if !uuidRe.MatchString(o.OrderID) {
		return ErrBadOrder
	}
	issued, expires := time.Unix(o.IssuedAt, 0), time.Unix(o.ExpiresAt, 0)
	if !expires.After(issued) || expires.Sub(issued) > MaxValidity || issued.After(now.Add(SignatureTolerance)) {
		return ErrBadOrder
	}
	if !now.Before(expires) {
		return ErrExpired
	}
	allowed := false
	for _, c := range rules.AllowedCountries {
		if c == o.Country {
			allowed = true
		}
	}
	list, known := networks[o.Country]
	if !allowed || !known {
		return ErrCountry
	}
	inCountry := false
	for _, n := range list {
		if n == o.Network {
			inCountry = true
		}
	}
	if !inCountry {
		return ErrNetwork
	}
	if o.Currency != "XOF" {
		return ErrCurrency
	}
	if o.Amount <= 0 || o.Amount > rules.MaxOrderAmount {
		return ErrAmount
	}
	code := callingCodes[o.Country]
	if !msisdnRe.MatchString(o.MSISDN) || len(o.MSISDN) <= len(code) || o.MSISDN[:len(code)] != code {
		return ErrMSISDN
	}
	return nil
}

// MaskMSISDN masque un numéro pour les journaux (« +226•••••456 »).
func MaskMSISDN(m string) string {
	if len(m) < 8 {
		return "•••"
	}
	return m[:4] + "•••••" + m[len(m)-3:]
}
