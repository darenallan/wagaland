package server

import (
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func discardLogger() *slog.Logger { return slog.New(slog.NewJSONHandler(io.Discard, nil)) }

func TestHealthz(t *testing.T) {
	rec := httptest.NewRecorder()
	Handler(Deps{Logger: discardLogger()}).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/healthz", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("statut %d, attendu 200", rec.Code)
	}
	var body map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || body["status"] != "ok" {
		t.Fatalf("corps inattendu : %s", rec.Body.String())
	}
	if got := rec.Header().Get("Cache-Control"); got != "no-store" {
		t.Errorf("Cache-Control = %q", got)
	}
	if got := rec.Header().Get("X-Content-Type-Options"); got != "nosniff" {
		t.Errorf("X-Content-Type-Options = %q", got)
	}
	if csp := rec.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "frame-ancestors 'none'") {
		t.Errorf("CSP = %q", csp)
	}
}

func TestHealthzRefusesOtherMethods(t *testing.T) {
	for _, method := range []string{http.MethodPost, http.MethodPut, http.MethodDelete} {
		rec := httptest.NewRecorder()
		Handler(Deps{Logger: discardLogger()}).ServeHTTP(rec, httptest.NewRequest(method, "/healthz", nil))
		if rec.Code == http.StatusOK {
			t.Errorf("%s /healthz ne doit pas répondre 200", method)
		}
	}
}

func TestUnknownRouteIs404JSON(t *testing.T) {
	rec := httptest.NewRecorder()
	Handler(Deps{Logger: discardLogger()}).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/payouts", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("statut %d, attendu 404", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "application/json") {
		t.Errorf("Content-Type = %q", ct)
	}
}

func TestLoggingNeverRecordsHeadersOrBody(t *testing.T) {
	var sb strings.Builder
	logger := slog.New(slog.NewJSONHandler(&sb, nil))
	req := httptest.NewRequest(http.MethodGet, "/healthz", strings.NewReader("corps-secret"))
	req.Header.Set("CF-Access-Client-Secret", "secret-en-tete")
	Handler(Deps{Logger: logger}).ServeHTTP(httptest.NewRecorder(), req)
	if strings.Contains(sb.String(), "secret") {
		t.Errorf("le journal contient des données sensibles : %s", sb.String())
	}
}

func TestServerTimeoutsAreSet(t *testing.T) {
	s := New("127.0.0.1:0", Deps{Logger: discardLogger()})
	if s.ReadHeaderTimeout <= 0 || s.ReadTimeout <= 0 || s.WriteTimeout <= 0 || s.IdleTimeout <= 0 {
		t.Fatal("les délais du serveur doivent tous être définis")
	}
	if s.ReadHeaderTimeout > 10*time.Second {
		t.Errorf("ReadHeaderTimeout trop long : %v", s.ReadHeaderTimeout)
	}
}
