package config

import (
	"bytes"
	"fmt"
	"log/slog"
	"strings"
	"testing"
)

const goodKey = "0123456789abcdef0123456789abcdef" // 32 octets

func validEnv() map[string]string {
	return map[string]string{
		EnvSaspayBaseURL:       "https://sandbox-api.saspay.me/api/v1/",
		EnvSaspayPayoutKey:     "sk_test_payout_secret",
		EnvOrderHMACKey:        goodKey,
		EnvListenAddr:          "127.0.0.1:8080",
		EnvAllowedCountries:    "BF,CI,BJ,TG,SN,ML,NE",
		EnvMaxOrderAmount:      "500000",
		EnvMaxDailyAmount:      "5000000",
		EnvStateDir:            "/var/lib/vinbet-payout-relay",
		EnvCustomerEmailDomain: "vinvest.win",
	}
}

func load(env map[string]string) (Config, error) {
	return Load(func(k string) string { return env[k] })
}

func TestLoad_Valid(t *testing.T) {
	cfg, err := load(validEnv())
	if err != nil {
		t.Fatalf("configuration valide refusée : %v", err)
	}
	if cfg.SaspayBaseURL != "https://sandbox-api.saspay.me/api/v1" {
		t.Errorf("slash final non retiré : %q", cfg.SaspayBaseURL)
	}
	if len(cfg.AllowedCountries) != 7 || cfg.MaxOrderAmount != 500000 || cfg.MaxDailyAmount != 5000000 {
		t.Errorf("valeurs inattendues : %+v", cfg.AllowedCountries)
	}
}

func TestLoad_FailsWhenAnyVariableIsMissing(t *testing.T) {
	for name := range validEnv() {
		t.Run(name, func(t *testing.T) {
			env := validEnv()
			delete(env, name)
			_, err := load(env)
			if err == nil {
				t.Fatalf("le démarrage doit échouer sans %s", name)
			}
			if !strings.Contains(err.Error(), name) {
				t.Errorf("l'erreur doit nommer la variable %s : %v", name, err)
			}
		})
	}
}

func TestLoad_ReportsAllProblemsAtOnce(t *testing.T) {
	_, err := load(map[string]string{})
	if err == nil {
		t.Fatal("une configuration vide doit échouer")
	}
	for name := range validEnv() {
		if !strings.Contains(err.Error(), name) {
			t.Errorf("%s absente du rapport d'erreurs", name)
		}
	}
}

func TestLoad_Rejects(t *testing.T) {
	cases := []struct {
		name, key, value string
	}{
		{"URL SasPay en HTTP hors localhost", EnvSaspayBaseURL, "http://api.saspay.me/api/v1"},
		{"URL SasPay sans hôte", EnvSaspayBaseURL, "https://"},
		{"clé HMAC trop courte", EnvOrderHMACKey, "court"},
		{"écoute sur toutes les interfaces", EnvListenAddr, "0.0.0.0:8080"},
		{"écoute sans hôte", EnvListenAddr, ":8080"},
		{"écoute sur IPv6 non locale", EnvListenAddr, "[::]:8080"},
		{"écoute sur une IP publique", EnvListenAddr, "203.0.113.10:8080"},
		{"port invalide", EnvListenAddr, "127.0.0.1:99999"},
		{"pays hors liste", EnvAllowedCountries, "BF,NG"},
		{"montant flottant", EnvMaxOrderAmount, "500.50"},
		{"montant nul", EnvMaxOrderAmount, "0"},
		{"montant négatif", EnvMaxDailyAmount, "-5"},
		{"plafond journalier sous le plafond d'ordre", EnvMaxDailyAmount, "1000"},
		{"dossier d'état relatif", EnvStateDir, "state"},
		{"dossier d'état multiple", EnvStateDir, "/a:/b"},
		{"domaine d'e-mail invalide", EnvCustomerEmailDomain, "pas un domaine"},
		{"pause invalide", EnvPaused, "peut-être"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			env := validEnv()
			env[tc.key] = tc.value
			if _, err := load(env); err == nil {
				t.Fatalf("%s=%q aurait dû être refusé", tc.key, tc.value)
			}
		})
	}
}

func TestLoad_AcceptsLoopbackVariants(t *testing.T) {
	for _, addr := range []string{"127.0.0.1:8080", "[::1]:8080", "localhost:8080"} {
		env := validEnv()
		env[EnvListenAddr] = addr
		if _, err := load(env); err != nil {
			t.Errorf("%s devrait être accepté : %v", addr, err)
		}
	}
	env := validEnv()
	env[EnvSaspayBaseURL] = "http://localhost:8788/api/v1" // fake-saspay en local
	if _, err := load(env); err != nil {
		t.Errorf("fake-saspay en HTTP local devrait être accepté : %v", err)
	}
}

func TestLoad_DeduplicatesCountries(t *testing.T) {
	env := validEnv()
	env[EnvAllowedCountries] = "bf, BF ,ci"
	cfg, err := load(env)
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(cfg.AllowedCountries, ","); got != "BF,CI" {
		t.Errorf("attendu BF,CI, obtenu %s", got)
	}
}

func TestSecretsNeverLeak(t *testing.T) {
	cfg, err := load(validEnv())
	if err != nil {
		t.Fatal(err)
	}
	secrets := []string{"sk_test_payout_secret", goodKey}

	var buf bytes.Buffer
	slog.New(slog.NewJSONHandler(&buf, nil)).Info("démarrage", "config", cfg)
	outputs := map[string]string{
		"slog": buf.String(),
		"%v":   fmt.Sprintf("%v", cfg),
		"%+v":  fmt.Sprintf("%+v", cfg),
		"%#v":  fmt.Sprintf("%#v", cfg),
	}
	for format, out := range outputs {
		for _, secret := range secrets {
			if strings.Contains(out, secret) {
				t.Errorf("le secret fuit via %s : %s", format, out)
			}
		}
	}
}

func TestErrorsNeverContainValues(t *testing.T) {
	env := validEnv()
	env[EnvOrderHMACKey] = "secret-trop-court"
	_, err := load(env)
	if err == nil || strings.Contains(err.Error(), "secret-trop-court") {
		t.Fatalf("l'erreur ne doit pas contenir la valeur : %v", err)
	}
}
