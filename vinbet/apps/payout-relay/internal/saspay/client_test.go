package saspay

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const orderID = "6f1c2b9e-4d3a-4b8e-9c1d-2a3b4c5d6e7f"
const payoutID = "a4b5c6d7-e8f9-4a0b-8c1d-2e3f4a5b6c7d"

func req() InitRequest {
	return InitRequest{OrderID: orderID, Country: "BF", Network: "orange_bf", MSISDN: "+22670123456", Amount: 5000, Email: "w-x@vinvest.win"}
}

func serve(t *testing.T, handler http.HandlerFunc) *Client {
	t.Helper()
	srv := httptest.NewServer(handler)
	t.Cleanup(srv.Close)
	return New(srv.URL+"/api/v1", "sk_test_payout_secret", nil)
}

func reply(status int, body string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_, _ = io.WriteString(w, body)
	}
}

func TestInitializeSendsExactlyWhatSasPayNeeds(t *testing.T) {
	var gotPath, gotAuth, gotKey string
	var body map[string]any
	c := serve(t, func(w http.ResponseWriter, r *http.Request) {
		gotPath, gotAuth, gotKey = r.URL.Path, r.Header.Get("Authorization"), r.Header.Get("Idempotency-Key")
		_ = json.NewDecoder(r.Body).Decode(&body)
		reply(http.StatusCreated, `{"message":"ok","id":"`+payoutID+`"}`)(w, r)
	})
	res := c.Initialize(context.Background(), req())
	if res.Kind != Accepted || res.PayoutID != payoutID {
		t.Fatalf("résultat %+v", res)
	}
	if gotPath != "/api/v1/payouts/initialize/" || gotAuth != "Bearer sk_test_payout_secret" || gotKey != orderID {
		t.Errorf("appel inattendu : %s %q %q", gotPath, gotAuth, gotKey)
	}
	if body["amount"] != "5000.00" || body["currency"] != "XOF" || body["country"] != "BF" ||
		body["method"] != "orange_bf" || body["fee_charge_mode"] != "DEDUCTED" {
		t.Errorf("corps inattendu : %v", body)
	}
	if rec, _ := body["recipient"].(map[string]any); rec["msisdn"] != "+22670123456" {
		t.Errorf("bénéficiaire : %v", body["recipient"])
	}
}

func TestInitializeClassification(t *testing.T) {
	cases := []struct {
		name   string
		status int
		body   string
		kind   Kind
		code   string
	}{
		{"201 enveloppe plate", 201, `{"id":"` + payoutID + `"}`, Accepted, ""},
		{"201 enveloppe { data }", 201, `{"success":true,"data":{"id":"` + payoutID + `"}}`, Accepted, ""},
		{"201 sans identifiant exploitable", 201, `{"id":"pas-un-uuid"}`, Unknown, "invalid_response"},
		{"422 méthode invalide : définitif", 422, `{"code":"invalid_method"}`, Rejected, "invalid_method"},
		{"422 client invalide : définitif", 422, `{"code":"invalid_customer"}`, Rejected, "invalid_customer"},
		{"422 devise/pays : définitif", 422, `{"code":"currency_country_mismatch"}`, Rejected, "currency_country_mismatch"},
		{"400 inconnu : définitif", 400, `{"code":"bad_request"}`, Rejected, "bad_request"},
		{"403 IP non autorisée : exploitation", 403, `{"code":"ip_not_whitelisted"}`, Unknown, "ip_not_whitelisted"},
		{"403 payout désactivé : exploitation", 403, `{"code":"payout_not_enabled"}`, Unknown, "payout_not_enabled"},
		{"422 portefeuille gelé : exploitation", 422, `{"code":"wallet_frozen"}`, Unknown, "wallet_frozen"},
		{"422 aucune route : exploitation", 422, `{"code":"no_route_available"}`, Unknown, "no_route_available"},
		{"401 clé refusée", 401, `{}`, Unknown, "http_401"},
		{"409 clé déjà vue", 409, `{}`, Unknown, "http_409"},
		{"429", 429, `{}`, Unknown, "http_429"},
		{"500", 500, `<html>`, Unknown, "http_500"},
		{"503", 503, ``, Unknown, "http_503"},
		{"code libre non sûr n'est jamais relayé", 422, `{"code":"Texte libre <script>"}`, Rejected, "http_422"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			res := serve(t, reply(tc.status, tc.body)).Initialize(context.Background(), req())
			if res.Kind != tc.kind || res.Code != tc.code {
				t.Errorf("%+v, attendu %s/%s", res, tc.kind, tc.code)
			}
		})
	}
}

func TestInitializeDoesNotFollowRedirectsAndTreatsThemAsUnknown(t *testing.T) {
	hits := 0
	target := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { hits++ }))
	defer target.Close()
	c := serve(t, func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL, http.StatusTemporaryRedirect)
	})
	if res := c.Initialize(context.Background(), req()); res.Kind != Unknown {
		t.Errorf("3xx : %+v", res)
	}
	if hits != 0 {
		t.Error("une redirection a été suivie : la clé PAYOUT aurait pu fuir")
	}
}

func TestInitializeTransportFailureIsUnknown(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	url := srv.URL
	srv.Close() // connexion refusée
	c := New(url+"/api/v1", "k", nil)
	if res := c.Initialize(context.Background(), req()); res.Kind != Unknown || res.Code != "transport" {
		t.Errorf("%+v", res)
	}
}

func TestInitializeTimeoutIsUnknown(t *testing.T) {
	c := serve(t, func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body) // sans lecture du corps, Go ne détecte pas la coupure du client
		select {
		case <-r.Context().Done():
		case <-time.After(3 * time.Second):
		}
	})
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if res := c.Initialize(ctx, req()); res.Kind != Unknown {
		t.Errorf("%+v", res)
	}
}

func TestVerify(t *testing.T) {
	ok := `{"id":"` + payoutID + `","status":"SUCCESS","requested_amount":"5000.00","net_amount":"4910.00","currency":"XOF","flow_direction":"OUTBOUND"}`
	v, err := serve(t, reply(200, ok)).Verify(context.Background(), payoutID)
	if err != nil || v.Status != "SUCCESS" || v.NetAmount == nil || *v.NetAmount != 4910 ||
		v.RequestedAmount == nil || *v.RequestedAmount != 5000 || v.Currency != "XOF" || v.FlowDirection != "OUTBOUND" {
		t.Fatalf("%+v %v", v, err)
	}
	// Montant décimal : jamais converti, signalé par nil (anomalie côté Worker).
	dec := strings.Replace(ok, `4910.00`, `4910.50`, 1)
	v, err = serve(t, reply(200, dec)).Verify(context.Background(), payoutID)
	if err != nil || v.NetAmount != nil {
		t.Errorf("montant décimal : %+v %v", v, err)
	}
	// Identifiant différent, statut HTTP d'erreur, identifiant mal formé : erreurs.
	other := strings.Replace(ok, payoutID, "b4b5c6d7-e8f9-4a0b-8c1d-2e3f4a5b6c7d", 1)
	if _, err := serve(t, reply(200, other)).Verify(context.Background(), payoutID); err == nil {
		t.Error("identifiant différent accepté")
	}
	if _, err := serve(t, reply(500, `{}`)).Verify(context.Background(), payoutID); err == nil {
		t.Error("500 accepté")
	}
	if _, err := serve(t, reply(200, ok)).Verify(context.Background(), "../etc/passwd"); err == nil {
		t.Error("identifiant mal formé accepté")
	}
}
