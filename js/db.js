const TYPES_FICHIER = [{
  description: 'Base de comptes SQLite',
  accept: { 'application/x-sqlite3': ['.db'] }
}];

let SQL = null;     // moteur sql.js
let db = null;      // base ouverte
let handle = null;  // fichier sur le disque

// ---------- Migrations ----------
// MIGRATIONS[n] fait passer la base de la version n à la version n+1.
// Chaque migration doit pouvoir être rejouée sans erreur.
const MIGRATIONS = [
  // v0 → v1
  base => {
    const colonnes = base.exec('PRAGMA table_info(comptes)')[0].values.map(v => v[1]);
    if (!colonnes.includes('compte_rattachement_id')) {
      base.run('ALTER TABLE comptes ADD COLUMN compte_rattachement_id INTEGER REFERENCES comptes(id)');
    }
    base.run('CREATE INDEX IF NOT EXISTS idx_comptes_rattachement ON comptes(compte_rattachement_id)');
  },   // ← virgule obligatoire
  // v1 → v2
  base => {
    const colonnes = base.exec('PRAGMA table_info(operations)')[0].values.map(v => v[1]);
    if (!colonnes.includes('contrepartie_id')) {
      base.run('ALTER TABLE operations ADD COLUMN contrepartie_id INTEGER REFERENCES operations(id)');
    }
    base.run('CREATE INDEX IF NOT EXISTS idx_operations_contrepartie ON operations(contrepartie_id)');
    // Rattrapage des remboursements entre comptes déjà saisis
    const res = base.exec(`
      SELECT a.id, b.id
      FROM operations a
      JOIN operations p ON p.id = a.operation_liee_id
      JOIN operations b ON b.operation_liee_id = a.operation_liee_id
                       AND b.compte_id = p.compte_id
                       AND b.montant_total = -a.montant_total
                       AND b.libelle_bancaire LIKE 'Remboursement par %'
      WHERE a.compte_id <> p.compte_id
        AND a.contrepartie_id IS NULL AND b.contrepartie_id IS NULL`);
    const pris = new Set();
    for (const [a, b] of res[0]?.values ?? []) {
      if (pris.has(a) || pris.has(b)) continue;
      pris.add(a); pris.add(b);
      base.run('UPDATE operations SET contrepartie_id = ? WHERE id = ?', [b, a]);
      base.run('UPDATE operations SET contrepartie_id = ? WHERE id = ?', [a, b]);
    }
  },
  // v2 → v3
  base => {
    base.run(`CREATE TABLE IF NOT EXISTS virements (
      id                   INTEGER PRIMARY KEY AUTOINCREMENT,
      compte_debiteur_id   INTEGER NOT NULL REFERENCES comptes(id),
      compte_crediteur_id  INTEGER NOT NULL REFERENCES comptes(id),
      montant              INTEGER NOT NULL CHECK (montant >= 0),
      date_banque          TEXT    NOT NULL,
      date_creation        TEXT    NOT NULL DEFAULT (datetime('now', 'localtime')))`);
    const colonnes = base.exec('PRAGMA table_info(operations)')[0].values.map(v => v[1]);
    if (!colonnes.includes('virement_id')) {
      base.run('ALTER TABLE operations ADD COLUMN virement_id INTEGER REFERENCES virements(id)');
    }
    base.run('CREATE INDEX IF NOT EXISTS idx_operations_virement ON operations(virement_id)');
  },
  // v3 → v4 : dépenses rapides et leurs remboursements
  base => {
    base.run(`CREATE TABLE IF NOT EXISTS depenses_rapides (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      compte_id    INTEGER NOT NULL REFERENCES comptes(id),
      rubrique_id  INTEGER NOT NULL REFERENCES rubriques(id),
      detail       TEXT,
      montant      INTEGER CHECK (montant IS NULL OR montant > 0),
      actif        INTEGER NOT NULL DEFAULT 1 CHECK (actif IN (0, 1)))`);
    base.run(`CREATE TABLE IF NOT EXISTS depenses_rapides_remb (
      id                 INTEGER PRIMARY KEY AUTOINCREMENT,
      depense_rapide_id  INTEGER NOT NULL REFERENCES depenses_rapides(id) ON DELETE CASCADE,
      type               TEXT    NOT NULL CHECK (type IN ('organisme', 'compte')),
      organisme          TEXT,
      compte_id          INTEGER REFERENCES comptes(id),
      montant            INTEGER CHECK (montant IS NULL OR montant > 0),
      ordre              INTEGER NOT NULL DEFAULT 0)`);
    base.run('CREATE INDEX IF NOT EXISTS idx_rapides_remb ON depenses_rapides_remb(depense_rapide_id)');
  },
  // v4 → v5 : provisions mensuelles et annuelles
  base => {
    base.run(`CREATE TABLE IF NOT EXISTS provisions (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      compte_id    INTEGER NOT NULL REFERENCES comptes(id),
      rubrique_id  INTEGER NOT NULL REFERENCES rubriques(id),
      type         TEXT    NOT NULL CHECK (type IN ('mensuelle', 'annuelle')),
      montant      INTEGER NOT NULL CHECK (montant > 0),
      annee_debut  INTEGER NOT NULL,
      annee_fin    INTEGER,
      actif        INTEGER NOT NULL DEFAULT 1 CHECK (actif IN (0, 1)))`);
    base.run('CREATE INDEX IF NOT EXISTS idx_provisions_compte ON provisions(compte_id, rubrique_id)');
  },
  // v5 → v6 : périodes des provisions au mois (AAAA-MM)
  base => {
    const colonnes = base.exec('PRAGMA table_info(provisions)')[0].values.map(v => v[1]);
    if (!colonnes.includes('mois_debut')) base.run('ALTER TABLE provisions ADD COLUMN mois_debut TEXT');
    if (!colonnes.includes('mois_fin')) base.run('ALTER TABLE provisions ADD COLUMN mois_fin TEXT');
    base.run("UPDATE provisions SET mois_debut = annee_debut || '-01' WHERE mois_debut IS NULL");
    base.run("UPDATE provisions SET mois_fin = annee_fin || '-12' WHERE mois_fin IS NULL AND annee_fin IS NOT NULL");
  },
  // v6 → v7 : réserves (argent mis de côté et fléché) et leurs mouvements
  base => {
    base.run(`CREATE TABLE IF NOT EXISTS reserves (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      nom          TEXT    NOT NULL UNIQUE,
      rubrique_id  INTEGER REFERENCES rubriques(id) ON DELETE SET NULL,
      objectif     INTEGER CHECK (objectif IS NULL OR objectif > 0),
      note         TEXT,
      actif        INTEGER NOT NULL DEFAULT 1 CHECK (actif IN (0, 1)))`);
    base.run(`CREATE TABLE IF NOT EXISTS mouvements_reserve (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      reserve_id       INTEGER NOT NULL REFERENCES reserves(id) ON DELETE CASCADE,
      compte_id        INTEGER NOT NULL REFERENCES comptes(id),
      date             TEXT    NOT NULL,
      type             TEXT    NOT NULL CHECK (type IN ('dotation', 'report', 'utilisation', 'transfert')),
      montant          INTEGER NOT NULL CHECK (montant <> 0),
      libelle          TEXT,
      provision_id     INTEGER REFERENCES provisions(id) ON DELETE SET NULL,
      annee_provision  INTEGER,
      operation_id     INTEGER REFERENCES operations(id) ON DELETE SET NULL,
      transfert_id     INTEGER)`);
    base.run('CREATE INDEX IF NOT EXISTS idx_mvt_reserve ON mouvements_reserve(reserve_id)');
    base.run('CREATE INDEX IF NOT EXISTS idx_mvt_reserve_compte ON mouvements_reserve(compte_id)');
    base.run('CREATE INDEX IF NOT EXISTS idx_mvt_reserve_operation ON mouvements_reserve(operation_id)');
    base.run('CREATE INDEX IF NOT EXISTS idx_mvt_reserve_provision ON mouvements_reserve(provision_id, annee_provision)');
  },
  // v7 → v8 : dépenses financées (en partie) par une réserve
  base => {
    const colonnes = base.exec('PRAGMA table_info(lignes_operation)')[0].values.map(v => v[1]);
    if (!colonnes.includes('reserve_id')) {
      // Une ligne avec reserve_id = part de la dépense prise dans la réserve (hors budget du mois)
      base.run('ALTER TABLE lignes_operation ADD COLUMN reserve_id INTEGER REFERENCES reserves(id) ON DELETE SET NULL');
    }
    base.run('CREATE INDEX IF NOT EXISTS idx_lignes_reserve ON lignes_operation(reserve_id)');
    // Supprimer une dépense supprime aussi son utilisation de réserve (la réserve est re-créditée)
    base.run(`CREATE TRIGGER IF NOT EXISTS trg_operations_suppr_reserve
      BEFORE DELETE ON operations
      BEGIN
        DELETE FROM mouvements_reserve WHERE operation_id = OLD.id AND type = 'utilisation';
      END`);
  },
  // v8 → v9 : opérations types d'une année (préparation d'une nouvelle année)
  base => {
    base.run(`CREATE TABLE IF NOT EXISTS modeles_annee (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      compte_id    INTEGER NOT NULL REFERENCES comptes(id),
      sens         INTEGER NOT NULL DEFAULT -1 CHECK (sens IN (-1, 1)),
      rubrique_id  INTEGER NOT NULL REFERENCES rubriques(id),
      detail       TEXT,
      montant      INTEGER NOT NULL CHECK (montant > 0),
      type         TEXT    NOT NULL CHECK (type IN ('unique', 'repetee')),
      mois_debut   INTEGER NOT NULL CHECK (mois_debut BETWEEN 1 AND 12),
      mois_fin     INTEGER CHECK (mois_fin IS NULL OR mois_fin BETWEEN 1 AND 12),
      actif        INTEGER NOT NULL DEFAULT 1 CHECK (actif IN (0, 1)))`);
    base.run(`CREATE TABLE IF NOT EXISTS modeles_annee_remb (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      modele_id  INTEGER NOT NULL REFERENCES modeles_annee(id) ON DELETE CASCADE,
      type       TEXT    NOT NULL CHECK (type IN ('organisme', 'personne', 'compte')),
      source     TEXT,
      compte_id  INTEGER REFERENCES comptes(id),
      montant    INTEGER CHECK (montant IS NULL OR montant > 0),
      ordre      INTEGER NOT NULL DEFAULT 0)`);
    base.run('CREATE INDEX IF NOT EXISTS idx_modeles_annee_remb ON modeles_annee_remb(modele_id)');
    // Années déjà créées pour chaque opération type (évite les doublons si on relance)
    base.run(`CREATE TABLE IF NOT EXISTS generations_annee (
      modele_id      INTEGER NOT NULL REFERENCES modeles_annee(id) ON DELETE CASCADE,
      annee          INTEGER NOT NULL,
      date_creation  TEXT    NOT NULL DEFAULT (datetime('now', 'localtime')),
      PRIMARY KEY (modele_id, annee))`);
  },
];

function migrer(base) {
  let version = base.exec('PRAGMA user_version')[0].values[0][0];
  while (version < MIGRATIONS.length) {
    const etape = MIGRATIONS[version]; // la migration qui fait passer à la version suivante
    etape(base);                        // on l'exécute sur la base
    version++;
    base.run(`PRAGMA user_version = ${version}`);
  }
}

export async function initialiserSQLite() {
  SQL = await initSqlJs({ locateFile: nom => `lib/${nom}` });
}

export const estOuverte = () => db !== null;
export const nomFichier = () => handle?.name ?? null;

// SQLite ne mémorise pas ce réglage dans le fichier : on le réactive à chaque fois
function activerContraintes() {
  db.run('PRAGMA foreign_keys = ON;');
}

function remplacer(nouvelleDb, nouveauHandle) {
  if (db) db.close();
  db = nouvelleDb;
  handle = nouveauHandle;
  activerContraintes();
}

export async function creerFichier() {
  const h = await window.showSaveFilePicker({ suggestedName: 'comptes.db', types: TYPES_FICHIER });
  const reponse = await fetch('sql/schema.sql');
  if (!reponse.ok) throw new Error('fichier sql/schema.sql introuvable');
  const schema = await reponse.text();
  const nouvelle = new SQL.Database();
  try {
    nouvelle.exec(schema);
    migrer(nouvelle); // sécurité si schema.sql n'est pas à jour
  } catch (e) {
    nouvelle.close();
    throw e;
  }
  remplacer(nouvelle, h);
  await enregistrer();
}

export async function ouvrirFichier() {
  const [h] = await window.showOpenFilePicker({ types: TYPES_FICHIER, multiple: false });
  const octets = new Uint8Array(await (await h.getFile()).arrayBuffer());
  const nouvelle = new SQL.Database(octets);
  try {
    const verif = nouvelle.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'comptes'");
    if (verif.length === 0) throw new Error('ce fichier ne contient pas la table « comptes »');
    migrer(nouvelle); // enregistrée dans le fichier à la prochaine modification
  } catch (e) {
    nouvelle.close();
    throw e;
  }
  remplacer(nouvelle, h);
}

export async function enregistrer() {
  const donnees = db.export();
  activerContraintes(); // export() remet les PRAGMA à leur valeur par défaut
  const flux = await handle.createWritable();
  await flux.write(donnees);
  await flux.close();
}

// Lecture : renvoie un tableau d'objets { colonne: valeur }
export function lire(sql, params = []) {
  const requete = db.prepare(sql);
  requete.bind(params);
  const lignes = [];
  while (requete.step()) lignes.push(requete.getAsObject());
  requete.free();
  return lignes;
}

// Écriture : INSERT, UPDATE, DELETE
export function executer(sql, params = []) {
  db.run(sql, params);
}
