// Commande payout-relay : relais de payout à IP fixe (DF-18). Aucun port entrant :
// il n'écoute que sur la boucle locale et n'est joint que via Cloudflare Tunnel.
package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/darenallan/wagaland/vinbet/payout-relay/internal/config"
	"github.com/darenallan/wagaland/vinbet/payout-relay/internal/journal"
	"github.com/darenallan/wagaland/vinbet/payout-relay/internal/order"
	"github.com/darenallan/wagaland/vinbet/payout-relay/internal/saspay"
	"github.com/darenallan/wagaland/vinbet/payout-relay/internal/server"
)

func main() {
	os.Exit(run())
}

func run() int {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))

	cfg, err := config.Load(os.Getenv)
	if err != nil {
		// Les erreurs nomment les variables fautives, jamais leurs valeurs.
		fmt.Fprintf(os.Stderr, "configuration invalide :\n%v\n", err)
		return 1
	}
	logger.Info("démarrage", "config", cfg)

	jr, err := journal.Open(cfg.StateDir, cfg.MaxDailyAmount, time.Now)
	if err != nil {
		logger.Error("journal inutilisable", "err", err.Error())
		return 1
	}
	defer jr.Close()

	srv := server.New(cfg.ListenAddr, server.Deps{
		Logger:      logger,
		HMACKey:     cfg.OrderHMACKey,
		Rules:       order.Rules{AllowedCountries: cfg.AllowedCountries, MaxOrderAmount: cfg.MaxOrderAmount},
		EmailDomain: cfg.EmailDomain,
		Paused:      cfg.Paused,
		Journal:     jr,
		Provider:    saspay.New(cfg.SaspayBaseURL, cfg.SaspayPayoutKey, nil),
		Now:         time.Now,
	})

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	errCh := make(chan error, 1)
	go func() { errCh <- srv.ListenAndServe() }()

	select {
	case err := <-errCh:
		if !errors.Is(err, http.ErrServerClosed) {
			logger.Error("serveur arrêté", "err", err.Error())
			return 1
		}
	case <-ctx.Done():
		logger.Info("arrêt demandé")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			logger.Error("arrêt forcé", "err", err.Error())
			return 1
		}
	}
	return 0
}
