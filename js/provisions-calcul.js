import * as db from './db.js';

export const TYPES_PROVISION = [
  { valeur: 'mensuelle', libelle: 'Mensuelle' },
  { valeur: 'annuelle',  libelle: 'Annuelle' },
];

// ---------- Outils de dates (mois au format AAAA-MM) ----------
const pad = n => String(n).padStart(2, '0');

// Mois courant : { annee: 2026, mois: 0 à 11 }
export function moisCourant() {
  const d = new Date();
  return { annee: d.getFullYear(), mois: d.getMonth() };
}

// (2026, 0) → "2026-01"
export const moisTexte = (annee, m) => `${annee}-${pad(m + 1)}`;

// ("2026-01", -1) → "2025-12"
export function moisDecale(texte, n) {
  const total = Number(texte.slice(0, 4)) * 12 + Number(texte.slice(5, 7)) - 1 + n;
  return moisTexte(Math.floor(total / 12), ((total % 12) + 12) % 12);
}

// "2026-09" → "09/2026" ; null → "…"
export const formatMois = texte => (texte ? `${texte.slice(5, 7)}/${texte.slice(0, 4)}` : '…');

// Période lisible : "2026 → …" (annuelle) ou "01/2026 → 08/2026" (mensuelle)
export function periodeTexte(p) {
  if (p.type === 'annuelle') return `${p.mois_debut.slice(0, 4)} → ${p.mois_fin ? p.mois_fin.slice(0, 4) : '…'}`;
  return `${formatMois(p.mois_debut)} → ${formatMois(p.mois_fin)}`;
}

// Deux périodes { mois_debut, mois_fin } se chevauchent-elles ?
export const chevauche = (a, b) =>
  a.mois_debut <= (b.mois_fin ?? '9999-12') && b.mois_debut <= (a.mois_fin ?? '9999-12');

const couvre = (p, mois) => p.mois_debut <= mois && (p.mois_fin === null || p.mois_fin >= mois);

// Partage un montant (centimes) en n parts entières ; le reste va sur la dernière
function partager(montant, n) {
  const part = Math.trunc(montant / n);
  const parts = Array(n).fill(part);
  parts[n - 1] += montant - part * n;
  return parts;
}

const somme = t => t.reduce((s, x) => s + x, 0);

// Compte courant (« monde ») de chaque compte : un courant est son propre monde,
// une épargne appartient au monde de son compte de rattachement, un compte externe à aucun
function chargerMondes() {
  const monde = new Map();
  for (const c of db.lire('SELECT id, type, compte_rattachement_id FROM comptes')) {
    if (c.type === 'Courant') monde.set(c.id, c.id);
    else if (c.type === 'Epargne' && c.compte_rattachement_id) monde.set(c.id, c.compte_rattachement_id);
  }
  return monde;
}

/**
 * Calcule toutes les provisions actives sur une année.
 * moisAnalyse : 0 à 11, le mois pour lequel on calcule « restantMois ».
 * Pour chaque provision, renvoie (tableaux de 12 mois, en centimes) :
 *   couvert, prevu, depenses, charge, restant, libere
 * et sur l'année : prevuAn, depenseAn, reporteAn, restantAnnee, libereAn, depassementAn
 * La part d'une dépense prise dans une réserve ne consomme pas les provisions ;
 * un report en réserve consomme la provision annuelle de l'année concernée.
 */
export function calculerProvisions(annee, moisAnalyse) {
  const now = moisCourant();
  const anneeClose = annee < now.annee;
  // Premier mois sur lequel répartir un dépassement annuel
  const debutRestant = annee === now.annee ? now.mois : (anneeClose ? 11 : 0);
  // Premier mois encore ouvert (les mois avant sont terminés)
  const debutOuvert = annee === now.annee ? now.mois : (anneeClose ? 12 : 0);

  const monde = chargerMondes();
  const parents = new Map(db.lire('SELECT id, parent_id FROM rubriques').map(r => [r.id, r.parent_id]));
  const provisions = db.lire(`
    SELECT id, compte_id, rubrique_id, type, montant, mois_debut, mois_fin
    FROM provisions
    WHERE actif = 1 AND mois_debut <= ? AND (mois_fin IS NULL OR mois_fin >= ?)`,
    [`${annee}-12`, `${annee}-01`]);

  // Anciennes utilisations de réserve reliées à une dépense sans ligne « réserve » : part financée (0 à 1)
  const finance = new Map(db.lire(`
    SELECT m.operation_id AS id, -SUM(m.montant) AS utilise, o.montant_total
    FROM mouvements_reserve m
    JOIN operations o ON o.id = m.operation_id
    WHERE m.type = 'utilisation' AND m.operation_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM lignes_operation x
                      WHERE x.operation_id = m.operation_id AND x.reserve_id IS NOT NULL)
    GROUP BY m.operation_id, o.montant_total`)
    .map(r => [r.id, r.montant_total === 0 ? 0 : Math.min(1, r.utilise / Math.abs(r.montant_total))]));

  // Reports en réserve du non-consommé de l'année
  const reports = new Map(db.lire(`
    SELECT provision_id AS id, SUM(montant) AS total
    FROM mouvements_reserve
    WHERE type = 'report' AND annee_provision = ? AND provision_id IS NOT NULL
    GROUP BY provision_id`, [annee]).map(r => [r.id, r.total]));

  // Plusieurs provisions possibles par compte et rubrique (une par période)
  const index = new Map();
  for (const p of provisions) {
    p.couvert = Array.from({ length: 12 }, (_, m) => couvre(p, moisTexte(annee, m)));
    p.depenses = Array(12).fill(0);
    const cle = `${p.compte_id}|${p.rubrique_id}`;
    if (!index.has(cle)) index.set(cle, []);
    index.get(cle).push(p);
  }

  // Chaque ligne (hors part prise dans une réserve) va à la provision la plus précise de son monde
  const lignes = db.lire(`
    SELECT l.operation_id, l.rubrique_id, l.montant, l.mois_imputation, o.compte_id
    FROM lignes_operation l
    JOIN operations o ON o.id = l.operation_id
    WHERE l.mois_imputation BETWEEN ? AND ? AND l.reserve_id IS NULL`, [`${annee}-01-01`, `${annee}-12-01`]);
  for (const l of lignes) {
    const w = monde.get(l.compte_id);
    if (!w) continue;
    const montant = Math.round(l.montant * (1 - (finance.get(l.operation_id) ?? 0)));
    if (montant === 0) continue;
    const m = Number(l.mois_imputation.slice(5, 7)) - 1;
    for (let r = l.rubrique_id; r != null; r = parents.get(r)) {
      const p = index.get(`${w}|${r}`)?.find(q => q.couvert[m]);
      if (p) {
        p.depenses[m] -= montant; // une dépense (négative) devient un montant dépensé positif
        break;
      }
    }
  }

  for (const p of provisions) {
    const d = p.depenses;
    p.depenseAn = somme(d);
    p.restant = Array(12).fill(0);
    p.libere = Array(12).fill(0);
    p.reporteAn = 0;

    if (p.type === 'mensuelle') {
      p.prevu = p.couvert.map(c => (c ? p.montant : 0));
      p.charge = d.map((x, m) => (p.couvert[m] ? Math.max(p.montant, x) : x));
      for (let m = 0; m < 12; m++) {
        if (!p.couvert[m]) continue;
        const reste = Math.max(0, p.montant - d[m]);
        if (m < debutOuvert) p.libere[m] = reste; // mois terminé : le reliquat est libéré
        else p.restant[m] = reste;
      }
      p.prevuAn = somme(p.prevu);
      p.restantAnnee = somme(p.restant);
      p.depassementAn = somme(d.map((x, m) => (p.couvert[m] ? Math.max(0, x - p.montant) : 0)));
    } else {
      p.reporteAn = reports.get(p.id) ?? 0;
      p.prevu = partager(p.montant, 12);
      p.charge = [...p.prevu];
      const exces = p.depenseAn - p.montant;
      if (exces > 0) { // dépassement réparti sur le mois en cours et les mois restants
        const parts = partager(exces, 12 - debutRestant);
        parts.forEach((x, k) => { p.charge[debutRestant + k] += x; });
      }
      const nonConsomme = Math.max(0, p.montant - p.depenseAn - p.reporteAn);
      if (anneeClose) {
        p.libere[11] = nonConsomme; // année terminée : la provision disparaît
        p.restantAnnee = 0;
      } else {
        p.restantAnnee = nonConsomme;
        for (let m = debutOuvert; m < 12; m++) {
          p.restant[m] = Math.min(Math.max(0, p.charge[m] - d[m]), nonConsomme);
        }
      }
      p.prevuAn = p.montant;
      p.depassementAn = Math.max(0, exces);
    }
    p.libereAn = somme(p.libere);
    p.restantMois = p.restant[moisAnalyse];
  }
  return provisions;
}

/**
 * Montant d'une provision annuelle encore reportable en réserve pour une année :
 * année terminée → non-consommé libéré ; année en cours ou future → restant de l'année.
 */
export function disponiblePourReport(provisionId, annee) {
  const p = calculerProvisions(annee, 0).find(q => q.id === provisionId);
  if (!p || p.type !== 'annuelle') return 0;
  return annee < moisCourant().annee ? p.libereAn : p.restantAnnee;
}

/**
 * Reste à vivre du mois en cours, pour chaque compte courant actif :
 * solde actuel + opérations prévues non passées (imputées jusqu'au mois en cours) − provisions restantes du mois
 */
export function calculerResteAVivre() {
  const { annee, mois } = moisCourant();
  const finMois = `${annee}-${pad(mois + 1)}-01`;
  const provisions = calculerProvisions(annee, mois);

  return db.lire(`
    SELECT c.id, c.nom,
           c.solde_initial + COALESCE((
             SELECT SUM(o.montant_total) FROM operations o
             WHERE o.compte_id = c.id AND o.statut = 'realisee'
               AND (c.date_solde_initial IS NULL OR o.date_banque > c.date_solde_initial)), 0) AS solde,
           COALESCE((
             SELECT SUM(o.montant_total) FROM operations o
             WHERE o.compte_id = c.id AND o.statut = 'prevue'
               AND COALESCE((SELECT MIN(l.mois_imputation) FROM lignes_operation l
                             WHERE l.operation_id = o.id), ?) <= ?), 0) AS prevues
    FROM comptes c
    WHERE c.actif = 1 AND c.type = 'Courant'
    ORDER BY c.ordre_affichage, c.nom`, [finMois, finMois])
    .map(c => {
      const provisionsRestantes = provisions
        .filter(p => p.compte_id === c.id)
        .reduce((s, p) => s + p.restantMois, 0);
      return { ...c, provisions: provisionsRestantes, reste: c.solde + c.prevues - provisionsRestantes };
    });
}