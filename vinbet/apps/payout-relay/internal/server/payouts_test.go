package server

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/darenallan/wagaland/vinbet/payout-relay/internal/journal"
	"github.com/darenallan/wagaland/vinbet/payout-relay/internal/order"
	"github.com/darenallan/wagaland/vinbet/payout-relay/internal/saspay"
)

const (
	orderID  = "6f1c2b9e-4d3a-4b8e-9c1d-2a3b4c5d6e7f"
	payoutID = "a4b5c6d7-e8f9-4a0b-8c1d-2e3f4a5b6c7d"
)

var hmacKey = []byte("0123456789abcdef0123456789abcdef")

// fakeProvider compte les appels et renvoie des verdicts scriptés.
type fakeProvider struct {
	mu      sync.Mutex
	inits   []saspay.InitRequest
	results []saspay.Result
	verify  saspay.Verified
	verErr  error
}

func (f *fakeProvider) Initialize(_ context.Context, r saspay.InitRequest) saspay.Result {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.inits = append(f.inits, r)
	if len(f.results) == 0 {
		return saspay.Result{Kind: saspay.Accepted, PayoutID: payoutID}
	}
	res := f.results[0]
	if len(f.results) > 1 {
		f.results = f.results[1:]
	}
	return res
}

func (f *fakeProvider) Verify(context.Context, string) (saspay.Verified, error) {
	return f.verify, f.verErr
}

func (f *fakeProvider) calls() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.inits)
}

type harness struct {
	t    *testing.T
	dir  string
	now  time.Time
	prov *fakeProvider
	deps Deps
}

func newHarness(t *testing.T) *harness {
	t.Helper()
	h := &harness{t: t, dir: t.TempDir(), now: time.Unix(1_780_000_000, 0), prov: &fakeProvider{}}
	h.reopen(500_000, 2_000_000)
	return h
}

// reopen recrée le journal (simule un redémarrage du relais) et le serveur.
func (h *harness) reopen(maxOrder, maxDaily int64) {
	clock := func() time.Time { return h.now }
	if h.deps.Journal != nil {
		_ = h.deps.Journal.Close()
	}
	j, err := journal.Open(h.dir, maxDaily, clock)
	if err != nil {
		h.t.Fatal(err)
	}
	h.t.Cleanup(func() { _ = j.Close() })
	h.deps = Deps{
		Logger:      discardLogger(),
		HMACKey:     hmacKey,
		Rules:       order.Rules{AllowedCountries: []string{"BF", "CI", "BJ", "TG", "SN", "ML", "NE"}, MaxOrderAmount: maxOrder},
		EmailDomain: "vinvest.win",
		Journal:     j,
		Provider:    h.prov,
		Now:         clock,
	}
}

func (h *harness) body(mutate func(*order.Order)) []byte {
	o := order.Order{
		OrderID: orderID, Country: "BF", Network: "orange_bf", MSISDN: "+22670123456", Amount: 5000,
		Currency: "XOF", IssuedAt: h.now.Unix(), ExpiresAt: h.now.Add(2 * time.Minute).Unix(),
	}
	if mutate != nil {
		mutate(&o)
	}
	raw, _ := json.Marshal(o)
	return raw
}

func (h *harness) post(path string, body []byte, mutate func(*http.Request)) *httptest.ResponseRecorder {
	ts := strconvI(h.now.Unix())
	req := httptest.NewRequest(http.MethodPost, path, bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(headerTimestamp, ts)
	req.Header.Set(headerSignature, order.Sign(hmacKey, ts, body))
	if mutate != nil {
		mutate(req)
	}
	rec := httptest.NewRecorder()
	Handler(h.deps).ServeHTTP(rec, req)
	return rec
}

func strconvI(n int64) string { return strconv.FormatInt(n, 10) }

func itoa(n int64) string { return strconv.FormatInt(n, 10) }

func http_NopBody(b []byte) io.ReadCloser { return io.NopCloser(bytes.NewReader(b)) }

func jsonLogger(w io.Writer) *slog.Logger { return slog.New(slog.NewJSONHandler(w, nil)) }

func decode(t *testing.T, rec *httptest.ResponseRecorder) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &m); err != nil {
		t.Fatalf("réponse non JSON (%d) : %s", rec.Code, rec.Body.String())
	}
	return m
}

func TestAcceptedOrderCallsSasPayOnceWithTheOrderIdAsKey(t *testing.T) {
	h := newHarness(t)
	rec := h.post("/v1/payouts", h.body(nil), nil)
	m := decode(t, rec)
	if rec.Code != 200 || m["outcome"] != "accepted" || m["payoutId"] != payoutID {
		t.Fatalf("%d %v", rec.Code, m)
	}
	if h.prov.calls() != 1 || h.prov.inits[0].OrderID != orderID || h.prov.inits[0].Amount != 5000 {
		t.Errorf("appels : %+v", h.prov.inits)
	}
	if got := h.prov.inits[0].Email; got != "w-6f1c2b9e4d3a4b8e9c1d2a3b4c5d6e7f@vinvest.win" {
		t.Errorf("e-mail technique : %s", got)
	}
}

func TestReplayOfAcceptedOrderNeverCallsSasPayAgain_EvenAfterRestart(t *testing.T) {
	h := newHarness(t)
	h.post("/v1/payouts", h.body(nil), nil)
	h.reopen(500_000, 2_000_000) // redémarrage du relais
	for i := 0; i < 3; i++ {
		m := decode(t, h.post("/v1/payouts", h.body(nil), nil))
		if m["outcome"] != "accepted" || m["payoutId"] != payoutID {
			t.Fatalf("rejeu %d : %v", i, m)
		}
	}
	if h.prov.calls() != 1 {
		t.Errorf("SasPay appelé %d fois pour un même ordre", h.prov.calls())
	}
}

func TestRejectedOrderIsFinalAndReplayed(t *testing.T) {
	h := newHarness(t)
	h.prov.results = []saspay.Result{{Kind: saspay.Rejected, Code: "invalid_method"}}
	for i := 0; i < 2; i++ {
		m := decode(t, h.post("/v1/payouts", h.body(nil), nil))
		if m["outcome"] != "rejected" || m["code"] != "invalid_method" {
			t.Fatalf("%v", m)
		}
	}
	if h.prov.calls() != 1 {
		t.Errorf("un rejet définitif ne doit pas être rejoué : %d appels", h.prov.calls())
	}
}

func TestUnknownOrderIsRetriedWithTheSameKeyUntilSasPayAnswers(t *testing.T) {
	h := newHarness(t)
	h.prov.results = []saspay.Result{{Kind: saspay.Unknown, Code: "transport"}, {Kind: saspay.Unknown, Code: "http_503"}, {Kind: saspay.Accepted, PayoutID: payoutID}}
	for i, want := range []string{"unknown", "unknown", "accepted"} {
		if m := decode(t, h.post("/v1/payouts", h.body(nil), nil)); m["outcome"] != want {
			t.Fatalf("essai %d : %v", i, m)
		}
	}
	for _, r := range h.prov.inits {
		if r.OrderID != orderID {
			t.Errorf("clé d'idempotence changée : %s", r.OrderID)
		}
	}
	// Une coupure en plein appel (« sending » au journal) puis redémarrage : rejeu avec la même clé.
	h2 := newHarness(t)
	h2.prov.results = []saspay.Result{{Kind: saspay.Unknown, Code: "transport"}}
	h2.post("/v1/payouts", h2.body(nil), nil)
	h2.reopen(500_000, 2_000_000)
	h2.prov.results = []saspay.Result{{Kind: saspay.Accepted, PayoutID: payoutID}}
	if m := decode(t, h2.post("/v1/payouts", h2.body(nil), nil)); m["outcome"] != "accepted" {
		t.Errorf("%v", m)
	}
	if h2.prov.calls() != 2 || h2.prov.inits[1].OrderID != orderID {
		t.Errorf("rejeu après redémarrage : %+v", h2.prov.inits)
	}
}

func TestConcurrentReplaysOfOneOrderMakeOneAcceptedCall(t *testing.T) {
	h := newHarness(t)
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			h.post("/v1/payouts", h.body(nil), nil)
		}()
	}
	wg.Wait()
	if h.prov.calls() != 1 {
		t.Errorf("SasPay appelé %d fois", h.prov.calls())
	}
}

func TestForgedOrExpiredOrOutOfRulesOrdersNeverReachSasPay(t *testing.T) {
	h := newHarness(t)
	cases := []struct {
		name   string
		body   []byte
		mutate func(*http.Request)
		code   int
	}{
		{"signature fausse", h.body(nil), func(r *http.Request) { r.Header.Set(headerSignature, strings.Repeat("0", 64)) }, 401},
		{"signature absente", h.body(nil), func(r *http.Request) { r.Header.Del(headerSignature) }, 401},
		{"horodatage ancien", h.body(nil), func(r *http.Request) {
			ts := itoa(h.now.Add(-121 * time.Second).Unix())
			r.Header.Set(headerTimestamp, ts)
			r.Header.Set(headerSignature, order.Sign(hmacKey, ts, h.body(nil)))
		}, 401},
		{"corps modifié après signature", h.body(nil), func(r *http.Request) {
			r.Body = http_NopBody(h.body(func(o *order.Order) { o.Amount = 50_000 }))
		}, 401},
		{"ordre expiré", h.body(func(o *order.Order) {
			o.IssuedAt = h.now.Add(-5 * time.Minute).Unix()
			o.ExpiresAt = h.now.Add(-time.Minute).Unix()
		}), nil, 422},
		{"pays hors liste", h.body(func(o *order.Order) { o.Country = "NG" }), nil, 422},
		{"réseau d'un autre pays", h.body(func(o *order.Order) { o.Network = "mtn_ci" }), nil, 422},
		{"montant au-dessus du plafond d'ordre", h.body(func(o *order.Order) { o.Amount = 500_001 }), nil, 422},
		{"numéro d'un autre pays", h.body(func(o *order.Order) { o.MSISDN = "+22507123456" }), nil, 422},
		{"devise", h.body(func(o *order.Order) { o.Currency = "XAF" }), nil, 422},
		{"mauvais type de contenu", h.body(nil), func(r *http.Request) { r.Header.Set("Content-Type", "text/plain") }, 415},
		{"corps trop gros", bytes.Repeat([]byte("a"), 5000), nil, 413},
	}
	for _, tc := range cases {
		rec := h.post("/v1/payouts", tc.body, tc.mutate)
		if tc.name == "corps trop gros" {
			// signé sur le corps trop gros : refusé avant même la signature
			if rec.Code != tc.code {
				t.Errorf("%s : %d", tc.name, rec.Code)
			}
			continue
		}
		if rec.Code != tc.code {
			t.Errorf("%s : %d %s", tc.name, rec.Code, rec.Body.String())
		}
	}
	if h.prov.calls() != 0 {
		t.Errorf("SasPay appelé %d fois pour des ordres refusés", h.prov.calls())
	}
}

func TestDailyCapRefusesWithoutCallingSasPay(t *testing.T) {
	h := newHarness(t)
	h.reopen(500_000, 8_000)
	if m := decode(t, h.post("/v1/payouts", h.body(nil), nil)); m["outcome"] != "accepted" {
		t.Fatal(m)
	}
	second := h.body(func(o *order.Order) { o.OrderID = "7a2d3c0f-5e4b-4c9f-8d2e-3b4c5d6e7f80"; o.Amount = 3001 })
	rec := h.post("/v1/payouts", second, nil)
	if rec.Code != 422 || decode(t, rec)["reason"] != "daily_cap" {
		t.Errorf("%d %s", rec.Code, rec.Body.String())
	}
	if h.prov.calls() != 1 {
		t.Errorf("appels : %d", h.prov.calls())
	}
	// Le plafond exact passe encore.
	ok := h.body(func(o *order.Order) { o.OrderID = "8b3e4d1a-6f5c-4d0a-9e3f-4c5d6e7f8091"; o.Amount = 3000 })
	if m := decode(t, h.post("/v1/payouts", ok, nil)); m["outcome"] != "accepted" {
		t.Errorf("%v", m)
	}
}

func TestPausedRelayRefusesNewOrders(t *testing.T) {
	h := newHarness(t)
	h.deps.Paused = true
	if rec := h.post("/v1/payouts", h.body(nil), nil); rec.Code != 503 || h.prov.calls() != 0 {
		t.Errorf("%d, %d appels", rec.Code, h.prov.calls())
	}
}

func TestVerifyIsSignedAndReturnsIntegersOrNull(t *testing.T) {
	h := newHarness(t)
	net, req := int64(4910), int64(5000)
	h.prov.verify = saspay.Verified{Status: "SUCCESS", NetAmount: &net, RequestedAmount: &req, Currency: "XOF", FlowDirection: "OUTBOUND"}
	body := []byte(`{"payoutId":"` + payoutID + `"}`)
	rec := h.post("/v1/payouts/verify", body, nil)
	m := decode(t, rec)
	if rec.Code != 200 || m["providerStatus"] != "SUCCESS" || m["netAmount"] != float64(4910) || m["requestedAmount"] != float64(5000) || m["flowDirection"] != "OUTBOUND" {
		t.Fatalf("%d %v", rec.Code, m)
	}
	if rec := h.post("/v1/payouts/verify", body, func(r *http.Request) { r.Header.Set(headerSignature, "00") }); rec.Code != 401 {
		t.Errorf("signature fausse : %d", rec.Code)
	}
	h.prov.verifyFails()
	if m := decode(t, h.post("/v1/payouts/verify", body, nil)); m["outcome"] != "unknown" {
		t.Errorf("%v", m)
	}
	if rec := h.post("/v1/payouts/verify", []byte(`{"payoutId":"x","extra":1}`), nil); rec.Code != 422 {
		t.Errorf("champ inconnu : %d", rec.Code)
	}
}

func (f *fakeProvider) verifyFails() { f.verErr = context.DeadlineExceeded }

func TestLogsNeverContainSecretsNumbersOrSignatures(t *testing.T) {
	var sb strings.Builder
	h := newHarness(t)
	h.deps.Logger = jsonLogger(&sb)
	h.post("/v1/payouts", h.body(nil), nil)
	h.post("/v1/payouts", h.body(nil), func(r *http.Request) { r.Header.Set(headerSignature, strings.Repeat("a", 64)) })
	out := sb.String()
	for _, secret := range []string{"+22670123456", "70123456", string(hmacKey), strings.Repeat("a", 64)} {
		if strings.Contains(out, secret) {
			t.Errorf("le journal contient %q", secret)
		}
	}
	if !strings.Contains(out, "+226•••••456") {
		t.Errorf("le numéro doit apparaître masqué : %s", out)
	}
}

func TestJournalFailureMeansNoPayment(t *testing.T) {
	h := newHarness(t)
	_ = h.deps.Journal.Close() // disque en panne : l'écriture échoue
	rec := h.post("/v1/payouts", h.body(nil), nil)
	if rec.Code != 503 || h.prov.calls() != 0 {
		t.Errorf("%d, %d appels : on ne paie jamais sans trace durable", rec.Code, h.prov.calls())
	}
}
