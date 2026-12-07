// Package config lit la configuration du relais depuis les variables d'environnement.
//
// Règles (doc 02 § 8, doc 14 § 4 et § 8) :
//   - aucune valeur par défaut : une variable manquante ou invalide fait ÉCHOUER le démarrage ;
//   - le relais n'écoute QUE sur la boucle locale (aucun port entrant) ;
//   - les secrets ne sont jamais écrits dans les logs ni dans les messages d'erreur.
package config

import (
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

// Variables d'environnement attendues (doc 14 § 4).
const (
	EnvSaspayBaseURL    = "SASPAY_BASE_URL"
	EnvSaspayPayoutKey  = "SASPAY_PAYOUT_KEY"
	EnvOrderHMACKey     = "PAYOUT_ORDER_HMAC_KEY"
	EnvListenAddr       = "LISTEN_ADDR"
	EnvAllowedCountries = "ALLOWED_COUNTRIES"
	EnvMaxOrderAmount   = "MAX_ORDER_AMOUNT"
	EnvMaxDailyAmount   = "MAX_DAILY_AMOUNT"
	// EnvStateDir : dossier inscriptible du journal des ordres (systemd : StateDirectory, STATE_DIRECTORY).
	EnvStateDir = "STATE_DIRECTORY"
	// EnvCustomerEmailDomain : domaine de l'e-mail technique exigé par SasPay (w-<ordre>@domaine).
	EnvCustomerEmailDomain = "CUSTOMER_EMAIL_DOMAIN"
	// EnvPaused (optionnelle) : "true" refuse tout nouvel ordre (503), sans arrêter le service.
	EnvPaused = "RELAY_PAUSED"
)

// MinHMACKeyBytes est la longueur minimale de la clé de signature des ordres.
const MinHMACKeyBytes = 32

var emailDomain = regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$`)

// supportedCountries est la liste fermée des 7 pays (DF-03, source : packages/shared/src/countries.ts).
var supportedCountries = map[string]struct{}{
	"BF": {}, "CI": {}, "BJ": {}, "TG": {}, "SN": {}, "ML": {}, "NE": {},
}

// Config est la configuration validée du relais.
type Config struct {
	SaspayBaseURL    string
	SaspayPayoutKey  string // secret : clé SasPay de scope PAYOUT, uniquement dans ce relais
	OrderHMACKey     []byte // secret : partagé avec le Worker (signature des ordres)
	ListenAddr       string
	AllowedCountries []string
	MaxOrderAmount   int64 // XOF, entier
	MaxDailyAmount   int64 // XOF, entier
	StateDir         string
	EmailDomain      string
	Paused           bool
}

// LogValue implémente slog.LogValuer : les secrets ne sortent jamais dans un log.
func (c Config) LogValue() slog.Value {
	return slog.GroupValue(
		slog.String("saspay_base_url", c.SaspayBaseURL),
		slog.String("saspay_payout_key", "[redacted]"),
		slog.String("order_hmac_key", "[redacted]"),
		slog.String("listen_addr", c.ListenAddr),
		slog.Any("allowed_countries", c.AllowedCountries),
		slog.Int64("max_order_amount", c.MaxOrderAmount),
		slog.Int64("max_daily_amount", c.MaxDailyAmount),
		slog.String("state_dir", c.StateDir),
		slog.Bool("paused", c.Paused),
	)
}

// String évite aussi la fuite par fmt.Printf("%v", cfg).
func (c Config) String() string { return "config{secrets masqués}" }

// GoString évite la fuite par %#v.
func (c Config) GoString() string { return c.String() }

// Load construit la configuration ; toutes les erreurs sont rapportées en une fois.
// Les messages citent le NOM de la variable, jamais sa valeur.
func Load(getenv func(string) string) (Config, error) {
	var (
		cfg  Config
		errs []error
	)
	get := func(name string) string { return strings.TrimSpace(getenv(name)) }
	fail := func(format string, args ...any) { errs = append(errs, fmt.Errorf(format, args...)) }

	// SASPAY_BASE_URL : HTTPS obligatoire (HTTP toléré seulement vers la boucle locale : fake-saspay).
	if raw := get(EnvSaspayBaseURL); raw == "" {
		fail("%s manquante", EnvSaspayBaseURL)
	} else if u, err := url.Parse(raw); err != nil || u.Host == "" {
		fail("%s invalide : URL attendue", EnvSaspayBaseURL)
	} else if u.Scheme != "https" && !(u.Scheme == "http" && isLoopbackHost(u.Hostname())) {
		fail("%s invalide : HTTPS obligatoire (HTTP autorisé uniquement vers localhost)", EnvSaspayBaseURL)
	} else {
		cfg.SaspayBaseURL = strings.TrimRight(raw, "/")
	}

	if v := get(EnvSaspayPayoutKey); v == "" {
		fail("%s manquante", EnvSaspayPayoutKey)
	} else {
		cfg.SaspayPayoutKey = v
	}

	if v := get(EnvOrderHMACKey); v == "" {
		fail("%s manquante", EnvOrderHMACKey)
	} else if len(v) < MinHMACKeyBytes {
		fail("%s trop courte : %d octets minimum", EnvOrderHMACKey, MinHMACKeyBytes)
	} else {
		cfg.OrderHMACKey = []byte(v)
	}

	// LISTEN_ADDR : boucle locale uniquement. Un hôte vide ou 0.0.0.0 exposerait le relais.
	if raw := get(EnvListenAddr); raw == "" {
		fail("%s manquante", EnvListenAddr)
	} else if host, port, err := net.SplitHostPort(raw); err != nil || port == "" {
		fail("%s invalide : « hôte:port » attendu", EnvListenAddr)
	} else if !isLoopbackHost(host) {
		fail("%s invalide : le relais doit écouter sur la boucle locale uniquement (127.0.0.1 ou ::1)", EnvListenAddr)
	} else if p, perr := strconv.Atoi(port); perr != nil || p < 1 || p > 65535 {
		fail("%s invalide : port hors limites", EnvListenAddr)
	} else {
		cfg.ListenAddr = raw
	}

	if raw := get(EnvAllowedCountries); raw == "" {
		fail("%s manquante", EnvAllowedCountries)
	} else {
		seen := map[string]struct{}{}
		for _, c := range strings.Split(raw, ",") {
			code := strings.ToUpper(strings.TrimSpace(c))
			if _, ok := supportedCountries[code]; !ok {
				fail("%s invalide : pays non pris en charge", EnvAllowedCountries)
				break
			}
			if _, dup := seen[code]; !dup {
				seen[code] = struct{}{}
				cfg.AllowedCountries = append(cfg.AllowedCountries, code)
			}
		}
	}

	cfg.MaxOrderAmount = positiveInt(get, EnvMaxOrderAmount, &errs)
	cfg.MaxDailyAmount = positiveInt(get, EnvMaxDailyAmount, &errs)
	if cfg.MaxOrderAmount > 0 && cfg.MaxDailyAmount > 0 && cfg.MaxDailyAmount < cfg.MaxOrderAmount {
		fail("%s doit être supérieur ou égal à %s", EnvMaxDailyAmount, EnvMaxOrderAmount)
	}

	if raw := get(EnvStateDir); raw == "" {
		fail("%s manquante", EnvStateDir)
	} else if !strings.HasPrefix(raw, "/") || strings.Contains(raw, ":") {
		fail("%s invalide : chemin absolu unique attendu", EnvStateDir)
	} else {
		cfg.StateDir = raw
	}

	if raw := get(EnvCustomerEmailDomain); raw == "" {
		fail("%s manquante", EnvCustomerEmailDomain)
	} else if !emailDomain.MatchString(raw) {
		fail("%s invalide : nom de domaine attendu", EnvCustomerEmailDomain)
	} else {
		cfg.EmailDomain = strings.ToLower(raw)
	}

	switch strings.ToLower(get(EnvPaused)) {
	case "", "false":
	case "true":
		cfg.Paused = true
	default:
		fail("%s invalide : true ou false attendu", EnvPaused)
	}

	if len(errs) > 0 {
		return Config{}, errors.Join(errs...)
	}
	return cfg, nil
}

// positiveInt lit un entier strictement positif (montant XOF : jamais de flottant).
func positiveInt(get func(string) string, name string, errs *[]error) int64 {
	raw := get(name)
	if raw == "" {
		*errs = append(*errs, fmt.Errorf("%s manquante", name))
		return 0
	}
	n, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || n <= 0 {
		*errs = append(*errs, fmt.Errorf("%s invalide : entier strictement positif attendu", name))
		return 0
	}
	return n
}

func isLoopbackHost(host string) bool {
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(strings.Trim(host, "[]"))
	return ip != nil && ip.IsLoopback()
}
