package order

import (
	"encoding/json"
	"os"
	"regexp"
	"sort"
	"strings"
	"testing"
	"time"
)

type vectors struct {
	Key   string `json:"key"`
	Valid []struct {
		Timestamp string `json:"timestamp"`
		Body      string `json:"body"`
		Signature string `json:"signature"`
	} `json:"valid"`
	Invalid []struct {
		Name      string `json:"name"`
		Timestamp string `json:"timestamp"`
		Body      string `json:"body"`
		Signature string `json:"signature"`
	} `json:"invalid"`
}

func loadVectors(t *testing.T) vectors {
	t.Helper()
	raw, err := os.ReadFile("../../../../packages/shared/test-vectors/payout-order.json")
	if err != nil {
		t.Fatalf("vecteurs partagés illisibles : %v", err)
	}
	var v vectors
	if err := json.Unmarshal(raw, &v); err != nil {
		t.Fatal(err)
	}
	return v
}

func TestSharedSignatureVectors(t *testing.T) {
	v := loadVectors(t)
	key := []byte(v.Key)
	for _, c := range v.Valid {
		if got := Sign(key, c.Timestamp, []byte(c.Body)); got != c.Signature {
			t.Errorf("Sign ≠ vecteur partagé : %s", got)
		}
		now := time.Unix(mustInt(t, c.Timestamp), 0)
		if err := VerifySignature(key, c.Timestamp, c.Signature, []byte(c.Body), now); err != nil {
			t.Errorf("signature valide refusée : %v", err)
		}
	}
	for _, c := range v.Invalid {
		now := time.Unix(mustInt(t, v.Valid[0].Timestamp), 0)
		if err := VerifySignature(key, c.Timestamp, c.Signature, []byte(c.Body), now); err == nil {
			t.Errorf("%s : signature invalide acceptée", c.Name)
		}
	}
}

func mustInt(t *testing.T, s string) int64 {
	t.Helper()
	var n int64
	for _, r := range s {
		n = n*10 + int64(r-'0')
	}
	return n
}

func TestSignatureTimestampTolerance(t *testing.T) {
	key := []byte("0123456789abcdef0123456789abcdef")
	body := []byte(`{}`)
	base := time.Unix(1_780_000_000, 0)
	ts := "1780000000"
	sig := Sign(key, ts, body)
	for _, tc := range []struct {
		name string
		now  time.Time
		ok   bool
	}{
		{"à l'heure", base, true},
		{"119 s plus tard", base.Add(119 * time.Second), true},
		{"121 s plus tard", base.Add(121 * time.Second), false},
		{"121 s dans le futur", base.Add(-121 * time.Second), false},
	} {
		err := VerifySignature(key, ts, sig, body, tc.now)
		if (err == nil) != tc.ok {
			t.Errorf("%s : err = %v", tc.name, err)
		}
	}
	if err := VerifySignature(key, "abc", sig, body, base); err != ErrBadTimestamp {
		t.Errorf("horodatage non numérique : %v", err)
	}
	if err := VerifySignature(key, ts, "zz", body, base); err != ErrBadSignature {
		t.Errorf("signature non hexadécimale : %v", err)
	}
}

func valid(now time.Time) Order {
	return Order{
		OrderID: "6f1c2b9e-4d3a-4b8e-9c1d-2a3b4c5d6e7f", Country: "BF", Network: "orange_bf",
		MSISDN: "+22670123456", Amount: 5000, Currency: "XOF",
		IssuedAt: now.Unix(), ExpiresAt: now.Add(2 * time.Minute).Unix(),
	}
}

var rules = Rules{AllowedCountries: []string{"BF", "CI", "BJ", "TG", "SN", "ML", "NE"}, MaxOrderAmount: 500_000}

func TestValidate(t *testing.T) {
	now := time.Unix(1_780_000_000, 0)
	if err := valid(now).Validate(rules, now); err != nil {
		t.Fatalf("ordre valide refusé : %v", err)
	}
	cases := []struct {
		name   string
		mutate func(*Order)
		now    time.Time
		want   error
	}{
		{"identifiant non UUID", func(o *Order) { o.OrderID = "pas-un-uuid" }, now, ErrBadOrder},
		{"expiré", func(*Order) {}, now.Add(3 * time.Minute), ErrExpired},
		{"validité trop longue", func(o *Order) { o.ExpiresAt = now.Add(11 * time.Minute).Unix() }, now, ErrBadOrder},
		{"expiration avant émission", func(o *Order) { o.ExpiresAt = o.IssuedAt - 1 }, now, ErrBadOrder},
		{"émis dans le futur", func(o *Order) {
			o.IssuedAt = now.Add(5 * time.Minute).Unix()
			o.ExpiresAt = now.Add(7 * time.Minute).Unix()
		}, now, ErrBadOrder},
		{"pays hors liste", func(o *Order) { o.Country = "NG" }, now, ErrCountry},
		{"réseau d'un autre pays", func(o *Order) { o.Network = "mtn_ci" }, now, ErrNetwork},
		{"réseau inconnu", func(o *Order) { o.Network = "paypal" }, now, ErrNetwork},
		{"devise", func(o *Order) { o.Currency = "XAF" }, now, ErrCurrency},
		{"montant nul", func(o *Order) { o.Amount = 0 }, now, ErrAmount},
		{"montant négatif", func(o *Order) { o.Amount = -5 }, now, ErrAmount},
		{"montant au-dessus du plafond d'ordre", func(o *Order) { o.Amount = 500_001 }, now, ErrAmount},
		{"numéro d'un autre pays", func(o *Order) { o.MSISDN = "+22507123456" }, now, ErrMSISDN},
		{"numéro sans plus", func(o *Order) { o.MSISDN = "22670123456" }, now, ErrMSISDN},
		{"numéro trop court", func(o *Order) { o.MSISDN = "+2267" }, now, ErrMSISDN},
	}
	for _, tc := range cases {
		o := valid(now)
		tc.mutate(&o)
		if err := o.Validate(rules, tc.now); err != tc.want {
			t.Errorf("%s : %v, attendu %v", tc.name, err, tc.want)
		}
	}
	// Un pays absent de la liste du VPS est refusé même s'il est connu.
	o := valid(now)
	if err := o.Validate(Rules{AllowedCountries: []string{"CI"}, MaxOrderAmount: 500_000}, now); err != ErrCountry {
		t.Errorf("pays non autorisé sur ce relais : %v", err)
	}
	// Montant maximal exact accepté.
	o = valid(now)
	o.Amount = 500_000
	if err := o.Validate(rules, now); err != nil {
		t.Errorf("plafond exact refusé : %v", err)
	}
}

func TestParseRefusesUnknownFieldsAndTrailingData(t *testing.T) {
	good := `{"orderId":"6f1c2b9e-4d3a-4b8e-9c1d-2a3b4c5d6e7f","country":"BF","network":"orange_bf","msisdn":"+22670123456","amount":5000,"currency":"XOF","issuedAt":1,"expiresAt":2}`
	if _, err := Parse([]byte(good)); err != nil {
		t.Fatalf("ordre valide refusé : %v", err)
	}
	for name, body := range map[string]string{
		"champ inconnu":     strings.Replace(good, `"amount"`, `"extra":1,"amount"`, 1),
		"montant décimal":   strings.Replace(good, `5000`, `5000.5`, 1),
		"montant en chaîne": strings.Replace(good, `5000`, `"5000"`, 1),
		"deux objets":       good + good,
		"données après":     good + ` x`,
		"pas du JSON":       `orderId=1`,
		"tableau":           `[` + good + `]`,
	} {
		if _, err := Parse([]byte(body)); err == nil {
			t.Errorf("%s : doit être refusé", name)
		}
	}
}

func TestMaskMSISDN(t *testing.T) {
	if got := MaskMSISDN("+22670123456"); got != "+226•••••456" || strings.Contains(got, "7012") {
		t.Errorf("masque = %q", got)
	}
}

// La table des réseaux du relais doit rester identique à packages/shared/src/countries.ts.
func TestNetworksMatchSharedCountries(t *testing.T) {
	raw, err := os.ReadFile("../../../../packages/shared/src/countries.ts")
	if err != nil {
		t.Fatal(err)
	}
	iso := regexp.MustCompile(`iso2: '([A-Z]{2})'`)
	net := regexp.MustCompile(`\{ code: '([a-z_]+)', name:`)
	got := map[string][]string{}
	current := ""
	for _, line := range strings.Split(string(raw), "\n") {
		if m := iso.FindStringSubmatch(line); m != nil {
			current = m[1]
		}
		if m := net.FindStringSubmatch(line); m != nil && current != "" {
			got[current] = append(got[current], m[1])
		}
	}
	want := Networks()
	if len(got) != len(want) {
		t.Fatalf("pays : %d dans countries.ts, %d dans le relais", len(got), len(want))
	}
	for country, codes := range got {
		a, b := append([]string(nil), codes...), append([]string(nil), want[country]...)
		sort.Strings(a)
		sort.Strings(b)
		if strings.Join(a, ",") != strings.Join(b, ",") {
			t.Errorf("%s : countries.ts %v ≠ relais %v", country, a, b)
		}
	}
	callCode := regexp.MustCompile(`callingCode: '([0-9]+)'`)
	calls := map[string]string{}
	current = ""
	for _, line := range strings.Split(string(raw), "\n") {
		if m := iso.FindStringSubmatch(line); m != nil {
			current = m[1]
		}
		if m := callCode.FindStringSubmatch(line); m != nil {
			calls[current] = "+" + m[1]
		}
	}
	for country, code := range calls {
		if callingCodes[country] != code {
			t.Errorf("%s : indicatif %s ≠ %s", country, code, callingCodes[country])
		}
	}
}
