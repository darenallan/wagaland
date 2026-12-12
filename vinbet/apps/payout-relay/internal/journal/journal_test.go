package journal

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func clock(t time.Time) func() time.Time { return func() time.Time { return t } }

const (
	a = "6f1c2b9e-4d3a-4b8e-9c1d-2a3b4c5d6e7f"
	b = "7a2d3c0f-5e4b-4c9f-8d2e-3b4c5d6e7f80"
	c = "8b3e4d1a-6f5c-4d0a-9e3f-4c5d6e7f8091"
)

func TestJournalSurvivesRestart(t *testing.T) {
	dir := t.TempDir()
	now := time.Date(2026, 12, 7, 10, 0, 0, 0, time.UTC)
	j, err := Open(dir, 100_000, clock(now))
	if err != nil {
		t.Fatal(err)
	}
	if err := j.Begin(a, 5000); err != nil {
		t.Fatal(err)
	}
	if err := j.Finish(a, StateAccepted, "payout-1", ""); err != nil {
		t.Fatal(err)
	}
	if err := j.Begin(b, 7000); err != nil { // reste « sending » : coupure en plein appel
		t.Fatal(err)
	}
	_ = j.Close()

	j2, err := Open(dir, 100_000, clock(now))
	if err != nil {
		t.Fatal(err)
	}
	defer j2.Close()
	if e, ok := j2.Get(a); !ok || e.State != StateAccepted || e.PayoutID != "payout-1" {
		t.Errorf("accepted perdu : %+v", e)
	}
	if e, ok := j2.Get(b); !ok || e.State != StateSending {
		t.Errorf("sending perdu : %+v", e)
	}
	// Le total du jour est reconstruit : 5 000 + 7 000 déjà pris en compte.
	if err := j2.Begin(c, 90_000); err != ErrDailyCap {
		t.Errorf("plafond du jour non reconstruit : %v", err)
	}
	if err := j2.Begin(c, 88_000); err != nil {
		t.Errorf("88 000 + 12 000 = 100 000 doit passer : %v", err)
	}
}

func TestDailyCapIsPerUTCDayAndRejectedOrdersDoNotCount(t *testing.T) {
	dir := t.TempDir()
	day1 := time.Date(2026, 12, 7, 23, 59, 0, 0, time.UTC)
	cur := day1
	j, err := Open(dir, 10_000, func() time.Time { return cur })
	if err != nil {
		t.Fatal(err)
	}
	defer j.Close()
	if err := j.Begin(a, 10_000); err != nil {
		t.Fatal(err)
	}
	if err := j.Begin(b, 1); err != ErrDailyCap {
		t.Fatalf("plafond atteint : %v", err)
	}
	if err := j.Finish(a, StateRejected, "", "invalid_method"); err != nil {
		t.Fatal(err)
	}
	if err := j.Begin(b, 10_000); err != nil {
		t.Errorf("un ordre rejeté ne compte pas : %v", err)
	}
	cur = day1.Add(2 * time.Minute) // minuit passé
	if err := j.Begin(c, 10_000); err != nil {
		t.Errorf("nouveau jour : %v", err)
	}
}

func TestDoubleBeginAndBadTransitions(t *testing.T) {
	j, err := Open(t.TempDir(), 100, clock(time.Now()))
	if err != nil {
		t.Fatal(err)
	}
	defer j.Close()
	if err := j.Begin(a, 10); err != nil {
		t.Fatal(err)
	}
	if err := j.Begin(a, 10); err == nil {
		t.Error("un même ordre ne peut pas être commencé deux fois")
	}
	if err := j.Finish(b, StateAccepted, "x", ""); err == nil {
		t.Error("finir un ordre inconnu doit échouer")
	}
	if err := j.Finish(a, StateAccepted, "x", ""); err != nil {
		t.Fatal(err)
	}
	if err := j.Finish(a, StateRejected, "", "x"); err == nil {
		t.Error("un ordre déjà accepté ne peut plus être rejeté")
	}
}

func TestTruncatedLastLineIsIgnoredButMiddleCorruptionFails(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "payouts.jsonl")
	good := `{"orderId":"` + a + `","state":"accepted","payoutId":"p","amount":5,"day":"2026-12-07","at":1}` + "\n"
	if err := os.WriteFile(path, []byte(good+`{"orderId":"`+b+`","sta`), 0o600); err != nil {
		t.Fatal(err)
	}
	j, err := Open(dir, 100, clock(time.Now()))
	if err != nil {
		t.Fatalf("dernière ligne tronquée : %v", err)
	}
	_ = j.Close()

	if err := os.WriteFile(path, []byte("pas du json\n"+good), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Open(dir, 100, clock(time.Now())); err == nil {
		t.Error("une ligne illisible au milieu doit faire échouer l'ouverture")
	}
}

func TestJournalFileIsPrivate(t *testing.T) {
	dir := t.TempDir()
	j, err := Open(dir, 100, clock(time.Now()))
	if err != nil {
		t.Fatal(err)
	}
	defer j.Close()
	info, err := os.Stat(filepath.Join(dir, "payouts.jsonl"))
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Errorf("droits = %v", info.Mode().Perm())
	}
}
