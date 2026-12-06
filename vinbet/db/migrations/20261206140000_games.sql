-- migrate:up

-- Catalogue des jeux (L2, doc 04 § 2 bis). Données de référence : les 5 jeux sont insérés ici car la
-- production en a besoin ; le nom, l'ordre ou le statut se changent ensuite par un simple UPDATE.
CREATE TABLE games (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug           text NOT NULL,
  name           text NOT NULL,
  tagline        text NOT NULL,
  engine_type    text NOT NULL,
  status         text NOT NULL DEFAULT 'coming_soon',
  sort_order     integer NOT NULL DEFAULT 100,
  thumbnail_path text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT games_slug_key UNIQUE (slug),
  CONSTRAINT games_slug_format CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) BETWEEN 2 AND 40),
  CONSTRAINT games_name_len CHECK (char_length(name) BETWEEN 1 AND 60),
  CONSTRAINT games_tagline_len CHECK (char_length(tagline) BETWEEN 1 AND 140),
  -- Pas de liste fermée : un engine_type inconnu ne doit rien casser (le front replie sur « Bientôt disponible »).
  CONSTRAINT games_engine_format CHECK (engine_type ~ '^[a-z][a-z0-9_]{1,29}$'),
  CONSTRAINT games_status_valid CHECK (status IN ('hidden','coming_soon','live','maintenance')),
  CONSTRAINT games_thumbnail_format CHECK (
    thumbnail_path IS NULL
    OR (thumbnail_path ~ '^/[A-Za-z0-9._/-]{1,200}$' AND thumbnail_path !~ '\.\.' AND thumbnail_path !~ '^//')
  )
);
CREATE INDEX games_sort_idx ON games (sort_order, name);
CREATE TRIGGER games_updated_at BEFORE UPDATE ON games FOR EACH ROW EXECUTE FUNCTION set_updated_at();

INSERT INTO games (slug, name, tagline, engine_type, sort_order) VALUES
  ('envol',            'Envol',            'Une fusée décolle : encaissez avant qu''elle ne s''envole.',                        'crash',    10),
  ('des-duel',         'Dés Duel',         'Lancez vos dés face à ceux de la banque.',                                           'dice',     20),
  ('la-roue',          'La Roue',          'Faites tourner la roue et découvrez votre multiplicateur.',                          'wheel',    30),
  ('pile-ou-face',     'Pile ou Face',     'Choisissez un côté, la pièce décide.',                                               'coinflip', 40),
  ('chasse-au-tresor', 'Chasse au trésor', 'Révélez les cases, évitez les pièges, encaissez quand vous voulez.',                 'mines',    50);

-- migrate:down
DROP TABLE games;
