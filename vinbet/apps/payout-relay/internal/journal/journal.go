// Package journal tient le journal local des ordres (doc 08 § 21) : défense en profondeur contre le
// double paiement. Fichier JSON Lines en ajout seul, `fsync` avant tout appel SasPay.
package journal

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// États d'un ordre.
const (
	StateSending  = "sending"  // appel SasPay lancé, résultat non encore connu
	StateAccepted = "accepted" // SasPay a créé le payout
	StateRejected = "rejected" // rejet définitif : aucun payout n'existe
)

// ErrDailyCap : le total du jour (UTC) dépasserait MAX_DAILY_AMOUNT.
var ErrDailyCap = errors.New("daily_cap")

// Entry est une ligne du journal. Aucun numéro de téléphone, aucune clé.
type Entry struct {
	OrderID  string `json:"orderId"`
	State    string `json:"state"`
	PayoutID string `json:"payoutId,omitempty"`
	Code     string `json:"code,omitempty"`
	Amount   int64  `json:"amount"`
	Day      string `json:"day"` // jour UTC de la première prise en compte (AAAA-MM-JJ)
	At       int64  `json:"at"`
}

// Journal est sûr en concurrence.
type Journal struct {
	mu      sync.Mutex
	file    *os.File
	entries map[string]Entry
	maxDay  int64
	now     func() time.Time
}

// Open ouvre (ou crée, droits 0600) `payouts.jsonl` dans dir et reconstruit l'état. Une dernière ligne
// tronquée (coupure en plein écriture) est ignorée ; toute autre ligne illisible fait échouer l'ouverture.
func Open(dir string, maxDaily int64, now func() time.Time) (*Journal, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("dossier du journal : %w", err)
	}
	path := filepath.Join(dir, "payouts.jsonl")
	f, err := os.OpenFile(path, os.O_RDWR|os.O_CREATE|os.O_APPEND, 0o600)
	if err != nil {
		return nil, fmt.Errorf("ouverture du journal : %w", err)
	}
	j := &Journal{file: f, entries: map[string]Entry{}, maxDay: maxDaily, now: now}
	if err := j.load(); err != nil {
		_ = f.Close()
		return nil, err
	}
	return j, nil
}

func (j *Journal) load() error {
	if _, err := j.file.Seek(0, 0); err != nil {
		return err
	}
	sc := bufio.NewScanner(j.file)
	sc.Buffer(make([]byte, 0, 64<<10), 1<<20)
	var bad int
	for sc.Scan() {
		if bad > 0 {
			return errors.New("journal corrompu : ligne illisible avant la fin")
		}
		var e Entry
		if err := json.Unmarshal(sc.Bytes(), &e); err != nil || e.OrderID == "" {
			bad++
			continue
		}
		j.entries[e.OrderID] = e
	}
	return sc.Err()
}

// Close ferme le fichier.
func (j *Journal) Close() error { return j.file.Close() }

// Get renvoie la dernière entrée connue d'un ordre.
func (j *Journal) Get(orderID string) (Entry, bool) {
	j.mu.Lock()
	defer j.mu.Unlock()
	e, ok := j.entries[orderID]
	return e, ok
}

func (j *Journal) today() string { return j.now().UTC().Format("2006-01-02") }

// dayTotal : somme des ordres pris en compte aujourd'hui (UTC) qui ne sont pas rejetés.
func (j *Journal) dayTotal() int64 {
	var total int64
	today := j.today()
	for _, e := range j.entries {
		if e.Day == today && e.State != StateRejected {
			total += e.Amount
		}
	}
	return total
}

// Begin enregistre un NOUVEL ordre en état « sending » (fsync) après contrôle du plafond du jour.
func (j *Journal) Begin(orderID string, amount int64) error {
	j.mu.Lock()
	defer j.mu.Unlock()
	if _, ok := j.entries[orderID]; ok {
		return errors.New("ordre déjà journalisé")
	}
	if j.dayTotal()+amount > j.maxDay {
		return ErrDailyCap
	}
	return j.write(Entry{OrderID: orderID, State: StateSending, Amount: amount, Day: j.today(), At: j.now().Unix()})
}

// Finish passe un ordre « sending » à « accepted » ou « rejected » (fsync).
func (j *Journal) Finish(orderID, state, payoutID, code string) error {
	j.mu.Lock()
	defer j.mu.Unlock()
	prev, ok := j.entries[orderID]
	if !ok || prev.State != StateSending {
		return errors.New("transition de journal interdite")
	}
	prev.State, prev.PayoutID, prev.Code, prev.At = state, payoutID, code, j.now().Unix()
	return j.write(prev)
}

func (j *Journal) write(e Entry) error {
	line, err := json.Marshal(e)
	if err != nil {
		return err
	}
	if _, err := j.file.Write(append(line, '\n')); err != nil {
		return err
	}
	if err := j.file.Sync(); err != nil {
		return err
	}
	j.entries[e.OrderID] = e
	return nil
}
