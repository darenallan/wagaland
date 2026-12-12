#!/usr/bin/env python3
"""Implémentation de RÉFÉRENCE indépendante des jeux instantanés (doc 09 § 14.2) : hmac/hashlib seulement.

Produit packages/shared/test-vectors/instant-games.json, rejoué par les tests TypeScript (Worker et navigateur).
Usage : python3 tools/scripts/games-reference.py > packages/shared/test-vectors/instant-games.json
Deux implémentations, mêmes résultats : si l'une dérive, un test échoue.
"""
import hashlib
import hmac
import json

RANGE = 1 << 53
SERVER_SEED = "00112233445566778899aabbccddeeff" * 2
CLIENT_SEED = "3fa9c1d27b40e865"
MASTER_KEY = "test-game-seed-key-0123456789abcdef-NOT-A-SECRET"
USER_ID = "0b5c1f0e-6d3a-4f4e-9a52-3c1d2f7a9b10"

COINFLIP = {"minBet": 250, "maxBet": 500000, "maxPayout": 5000000, "rtpBp": 9700, "winM100": 194}
DICE = {"minBet": 250, "maxBet": 500000, "maxPayout": 5000000, "rtpBp": 9700, "winM100": 193, "tieM100": 100}
SEGMENTS = [1000, 50, 0, 150, 0, 100, 200, 0, 50, 100, 0, 50, 300, 0, 100, 150, 100, 50, 0, 200, 0, 50, 0, 50, 0, 500,
            50, 0, 150, 50, 0, 200, 50, 100, 0, 100, 0, 300, 100, 0, 100, 0, 150, 0, 50, 0, 50, 100, 0, 100]
WHEEL = {"minBet": 250, "maxBet": 500000, "maxPayout": 5000000, "rtpBp": 9700, "segments": SEGMENTS}
MINES = {"minBet": 250, "maxBet": 500000, "maxPayout": 5000000, "rtpBp": 9700, "cells": 25, "columns": 5,
         "mineChoices": [1, 3, 5, 10], "defaultMines": 3, "openTtlMs": 3600000}


def block(seed_hex, context, nonce, cursor):
    msg = f"vinbet:v1:{context}:{nonce}:{cursor}".encode()
    return hmac.new(bytes.fromhex(seed_hex), msg, hashlib.sha256).digest()


def u53(b):
    return int.from_bytes(b[:7], "big") >> 3


class Drawer:
    def __init__(self, seed_hex, engine, client_seed, nonce, blocks):
        ctx = f"{engine}:{client_seed}"
        self.u = [u53(block(seed_hex, ctx, nonce, c)) for c in range(blocks)]
        self.i = 0

    def draw(self, n):
        limit = RANGE - (RANGE % n)
        while True:
            u = self.u[self.i]
            self.i += 1
            if u < limit:
                return u % n


def coinflip(nonce, side):
    d = Drawer(SERVER_SEED, "coinflip", CLIENT_SEED, nonce, 4)
    result = "pile" if d.draw(2) == 0 else "face"
    return {"result": {"side": result}, "m100": COINFLIP["winM100"] if result == side else 0}


def dice(nonce):
    d = Drawer(SERVER_SEED, "dice", CLIENT_SEED, nonce, 8)
    p1, p2, b1, b2 = (d.draw(6) + 1 for _ in range(4))
    p, b = p1 + p2, b1 + b2
    outcome = "win" if p > b else "tie" if p == b else "lose"
    m100 = {"win": DICE["winM100"], "tie": DICE["tieM100"], "lose": 0}[outcome]
    return {"result": {"player": [p1, p2], "bank": [b1, b2], "outcome": outcome}, "m100": m100}


def wheel(nonce):
    d = Drawer(SERVER_SEED, "wheel", CLIENT_SEED, nonce, 4)
    i = d.draw(len(SEGMENTS))
    return {"result": {"index": i, "m100": SEGMENTS[i]}, "m100": SEGMENTS[i]}


def mines_layout(nonce, m):
    d = Drawer(SERVER_SEED, "mines", CLIENT_SEED, nonce, 40)
    a = list(range(MINES["cells"]))
    for i in range(m):
        j = i + d.draw(MINES["cells"] - i)
        a[i], a[j] = a[j], a[i]
    return a[:m]


def comb(n, k):
    if k < 0 or k > n:
        return 0
    r = 1
    for i in range(1, min(k, n - k) + 1):
        r = r * (n - min(k, n - k) + i) // i
    return r


def mines_m100(m, k):
    return MINES["rtpBp"] * comb(MINES["cells"], k) // (100 * comb(MINES["cells"] - m, k))


out = {
    "description": "Vecteurs des jeux instantanés (doc 09 § 14) produits par tools/scripts/games-reference.py (Python, hmac/hashlib)",
    "serverSeed": SERVER_SEED,
    "commitment": hashlib.sha256(bytes.fromhex(SERVER_SEED)).hexdigest(),
    "clientSeed": CLIENT_SEED,
    "masterKey": MASTER_KEY,
    "userId": USER_ID,
    "derivedSeeds": [
        {"index": i, "serverSeed": hmac.new(MASTER_KEY.encode(), f"vinbet:v1:seed:{USER_ID}:{i}".encode(), hashlib.sha256).hexdigest()}
        for i in (1, 2, 3)
    ],
    "blocks": [
        {"engine": "coinflip", "nonce": n, "cursor": c, "u": str(u53(block(SERVER_SEED, f"coinflip:{CLIENT_SEED}", n, c)))}
        for n in (1, 2) for c in (0, 1)
    ],
    "configs": {"coinflip": COINFLIP, "dice": DICE, "wheel": WHEEL, "mines": MINES},
    "coinflip": [{"nonce": n, "side": s, **coinflip(n, s)} for n in range(1, 9) for s in ("pile",)],
    "dice": [{"nonce": n, **dice(n)} for n in range(1, 13)],
    "wheel": [{"nonce": n, **wheel(n)} for n in range(1, 13)],
    "mines": [{"nonce": n, "mines": m, "layout": mines_layout(n, m)} for n in range(1, 5) for m in (1, 3, 5, 10)],
    "minesTable": {str(m): [mines_m100(m, k) for k in range(1, 26 - m)] for m in (1, 3, 5, 10)},
}
print(json.dumps(out, indent=2))
