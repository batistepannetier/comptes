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
// Mois au format AAAA-MM quel que soit le format stocké (AAAA, AAAA-MM ou AAAA-MM-JJ)
function normaliserMois(texte, finAnnee) {
  if (!texte) return null;
  const t = String(texte).trim();
  if (/^\d{4}$/.test(t)) return `${t}-${finAnnee ? '12' : '01'}`;
  return t.slice(0, 7);
}
const couvre = (p, mois) => p.debut <= mois && (p.fin === null || p.fin >= mois);
// Partage un montant (centimes) en n parts entières ; le reste va sur la dernière
function partager(montant, n) {
  const part = Math.trunc(montant / n);
  const parts = Array(n).fill(part);
  parts[n - 1] += montant - part * n;
  return parts;
}
const somme = t => t.reduce((s, x) => s + x, 0);
// Compte courant (« monde ») de chaque compte : un courant est son propre monde ;
// avec avecEpargne, une épargne appartient au monde de son compte de rattachement ; un compte externe à aucun
function chargerMondes(avecEpargne) {
  const monde = new Map();
  for (const c of db.lire('SELECT id, type, compte_rattachement_id FROM comptes')) {
    if (c.type === 'Courant') monde.set(c.id, c.id);
    else if (avecEpargne && c.type === 'Epargne' && c.compte_rattachement_id) monde.set(c.id, c.compte_rattachement_id);
  }
  return monde;
}
/**
 * Calcule toutes les provisions actives sur une année.
 * moisAnalyse : 0 à 11, le mois pour lequel on renvoie « restantMois ».
 * options.avecEpargne (vrai par défaut) : compter aussi les dépenses des comptes épargne rattachés.
 *
 * Imputation des dépenses (hors part prise dans une réserve) :
 * - une dépense va à la provision la plus précise qui couvre son mois (sa rubrique, sinon la rubrique parente…) ;
 * - ce qui dépasse une provision remonte à la provision de la rubrique parente, s'il y en a une
 *   (mensuelle : au-delà du montant du mois ; annuelle : au-delà du montant de l'année).
 *
 * Effet sur l'argent du mois (tableau « effet », positif = argent mis de côté, négatif = compensation) :
 * - mensuelle : montant − dépenses du mois (jamais négatif) ; mois terminé : 0, la provision est libérée ;
 * - annuelle (lissage) : chaque mois coûte 1/12 du montant ; les dépenses de l'année sont compensées le mois
 *   où elles arrivent (effet = 1/12 − dépenses du mois, négatif si la dépense dépasse le 1/12).
 *   Un dépassement annuel sans provision parente est réparti sur le mois en cours et les mois restants.
 *   Année terminée : le non-consommé non reporté en réserve est libéré en décembre.
 *
 * Pour chaque provision, renvoie (tableaux de 12 mois, en centimes) :
 *   couvert, prevu, depenses (imputées, y compris reçues des sous-rubriques), remonte (envoyé au parent),
 *   garde (depenses − remonte), charge, effet, restant (effet positif), libere
 * et sur l'année : prevuAn, depenseAn, reporteAn, restantAnnee, libereAn, depassementAn, remonteAn
 */
export function calculerProvisions(annee, moisAnalyse, options = {}) {
  const avecEpargne = options.avecEpargne !== false;
  const now = moisCourant();
  const anneeClose = annee < now.annee;
  // Premier mois sur lequel répartir un dépassement annuel
  const debutRestant = annee === now.annee ? now.mois : (anneeClose ? 11 : 0);
  // Premier mois encore ouvert (les mois avant sont terminés)
  const debutOuvert = annee === now.annee ? now.mois : (anneeClose ? 12 : 0);
  const moisDeLAnnee = Array.from({ length: 12 }, (_, m) => moisTexte(annee, m));
  const monde = chargerMondes(avecEpargne);
  const parents = new Map(db.lire('SELECT id, parent_id FROM rubriques').map(r => [r.id, r.parent_id]));
  const provisions = db.lire(
    'SELECT id, compte_id, rubrique_id, type, montant, mois_debut, mois_fin FROM provisions WHERE actif = 1')
    .map(p => ({ ...p, debut: normaliserMois(p.mois_debut, false), fin: normaliserMois(p.mois_fin, true) }))
    .filter(p => p.debut && p.debut <= `${annee}-12` && (p.fin === null || p.fin >= `${annee}-01`));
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
  // Index : plusieurs provisions possibles par compte et rubrique (une par période)
  const index = new Map();
  for (const p of provisions) {
    p.couvert = moisDeLAnnee.map(m => couvre(p, m));
    p.depenses = Array(12).fill(0);
    p.remonte = Array(12).fill(0);
    const cle = `${p.compte_id}|${p.rubrique_id}`;
    if (!index.has(cle)) index.set(cle, []);
    index.get(cle).push(p);
  }
  // Provision la plus précise d'un monde, à partir d'une rubrique (incluse), qui couvre le mois m
  const provisionDepuis = (w, rubrique, m) => {
    for (let r = rubrique; r != null; r = parents.get(r)) {
      const p = index.get(`${w}|${r}`)?.find(q => q.couvert[m]);
      if (p) return p;
    }
    return null;
  };
  // Provision parente : à partir de la rubrique parente de la provision
  const parente = (p, m) => provisionDepuis(p.compte_id, parents.get(p.rubrique_id), m);
  // Profondeur de rubrique : on traite les plus précises d'abord pour faire remonter les dépassements
  const profondeur = new Map();
  const prof = r => {
    if (!profondeur.has(r)) profondeur.set(r, parents.get(r) == null ? 0 : prof(parents.get(r)) + 1);
    return profondeur.get(r);
  };
  const ordre = [...provisions].sort((a, b) => prof(b.rubrique_id) - prof(a.rubrique_id));
  // 1. Dépenses directes : chaque ligne va à la provision la plus précise de son monde
  const lignes = db.lire(`
    SELECT l.operation_id, l.rubrique_id, l.montant, l.mois_imputation, o.compte_id
    FROM lignes_operation l
    JOIN operations o ON o.id = l.operation_id
    WHERE l.mois_imputation BETWEEN ? AND ? AND l.reserve_id IS NULL`, [`${annee}-01-01`, `${annee}-12-31`]);
  for (const l of lignes) {
    const w = monde.get(l.compte_id);
    if (!w) continue;
    const montant = Math.round(l.montant * (1 - (finance.get(l.operation_id) ?? 0)));
    if (montant === 0) continue;
    const m = Number(l.mois_imputation.slice(5, 7)) - 1;
    const p = provisionDepuis(w, l.rubrique_id, m);
    if (p) p.depenses[m] -= montant; // une dépense (négative) devient un montant dépensé positif
  }
  // 2. Dépassements : mois par mois, des rubriques les plus précises vers les plus larges
  const cumul = new Map(provisions.map(p => [p.id, 0])); // dépenses gardées depuis janvier (annuelles)
  for (let m = 0; m < 12; m++) {
    for (const p of ordre) {
      if (!p.couvert[m]) continue;
      const total = p.depenses[m];
      let exces;
      if (p.type === 'mensuelle') {
        exces = Math.max(0, total - p.montant);
      } else {
        const avant = cumul.get(p.id);
        const apres = avant + total;
        exces = Math.max(0, apres - p.montant) - Math.max(0, avant - p.montant);
        exces = Math.max(0, Math.min(exces, total));
      }
      const parent = exces > 0 ? parente(p, m) : null;
      if (parent) {
        p.remonte[m] = exces;
        parent.depenses[m] += exces;
      }
      cumul.set(p.id, cumul.get(p.id) + total - p.remonte[m]);
    }
  }
  // 3. Effet sur chaque mois
  for (const p of provisions) {
    const garde = p.depenses.map((d, m) => d - p.remonte[m]);
    p.garde = garde;
    p.depenseAn = somme(garde);
    p.remonteAn = somme(p.remonte);
    p.effet = Array(12).fill(0);
    p.restant = Array(12).fill(0);
    p.libere = Array(12).fill(0);
    p.reporteAn = 0;
    if (p.type === 'mensuelle') {
      p.prevu = p.couvert.map(c => (c ? p.montant : 0));
      p.charge = garde.map((x, m) => (p.couvert[m] ? Math.max(p.montant, x) : x));
      for (let m = 0; m < 12; m++) {
        if (!p.couvert[m]) continue;
        const reste = Math.max(0, p.montant - garde[m]);
        if (m < debutOuvert) p.libere[m] = reste; // mois terminé : le reliquat est libéré
        else p.effet[m] = reste;
      }
      p.prevuAn = somme(p.prevu);
      p.restantAnnee = somme(p.effet);
      p.depassementAn = somme(garde.map((x, m) => (p.couvert[m] ? Math.max(0, x - p.montant) : 0)));
    } else {
      p.reporteAn = reports.get(p.id) ?? 0;
      p.prevu = partager(p.montant, 12);
      p.charge = [...p.prevu];
      const exces = p.depenseAn - p.montant; // reste positif seulement sans provision parente
      if (exces > 0) { // dépassement réparti sur le mois en cours et les mois restants
        const parts = partager(exces, 12 - debutRestant);
        parts.forEach((x, k) => { p.charge[debutRestant + k] += x; });
      }
      // Lissage : chaque mois coûte sa part, les dépenses sont compensées le mois où elles arrivent
      p.effet = p.charge.map((c, m) => c - garde[m]);
      const nonConsomme = Math.max(0, p.montant - p.depenseAn - p.reporteAn);
      if (anneeClose) {
        p.libere[11] = nonConsomme; // année terminée : la provision non consommée est libérée
        p.effet[11] -= nonConsomme;
        p.restantAnnee = 0;
      } else {
        p.restantAnnee = nonConsomme;
      }
      p.prevuAn = p.montant;
      p.depassementAn = Math.max(0, exces);
    }
    p.restant = p.effet.map(x => Math.max(0, x));
    p.libereAn = somme(p.libere);
    p.restantMois = p.restant[moisAnalyse];
    p.effetMois = p.effet[moisAnalyse];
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
 * (une compensation n'augmente pas le reste à vivre : seule la partie mise de côté est retirée)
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
/**
 * Argent disponible d'un mois, par compte courant actif (comptes épargne exclus) :
 *   revenus − dépenses imputés sur le mois (réalisés et prévus, quote-part des échelonnements,
 *   hors part prise dans une réserve) − effet des provisions du mois (une compensation s'ajoute)
 *   − dotations de réserves faites sur ce compte courant pendant le mois (date du mouvement ;
 *   une dotation négative, c'est-à-dire un retrait de réserve, rend l'argent au mois).
 * Les reports de provision en réserve, utilisations et transferts ne sont pas comptés : ils sont déjà
 * pris en compte par les provisions, les lignes « réserve » des dépenses et les virements entre comptes.
 * listeMois : ['2026-11', '2026-12', …]
 * Renvoie [{ id, nom, mois: [{ mois, revenus, depenses, provisions, reserves, dispo }] }]
 */
export function calculerArgentDisponible(listeMois) {
  const courants = db.lire(
    "SELECT id, nom FROM comptes WHERE actif = 1 AND type = 'Courant' ORDER BY ordre_affichage, nom");
  if (courants.length === 0 || listeMois.length === 0) return [];
  const estCourant = new Set(courants.map(c => c.id));
  const debut = `${listeMois[0]}-01`;
  const fin = `${listeMois[listeMois.length - 1]}-31`;
  const flux = new Map(); // `${compte}|${mois}` → { revenus, depenses }
  for (const l of db.lire(`
    SELECT o.compte_id, substr(l.mois_imputation, 1, 7) AS mois,
           SUM(CASE WHEN l.montant > 0 THEN l.montant ELSE 0 END) AS revenus,
           SUM(CASE WHEN l.montant < 0 THEN -l.montant ELSE 0 END) AS depenses
    FROM lignes_operation l
    JOIN operations o ON o.id = l.operation_id
    WHERE l.reserve_id IS NULL AND l.mois_imputation BETWEEN ? AND ?
    GROUP BY o.compte_id, substr(l.mois_imputation, 1, 7)`, [debut, fin])) {
    if (!estCourant.has(l.compte_id)) continue;
    flux.set(`${l.compte_id}|${l.mois}`, { revenus: l.revenus, depenses: l.depenses });
  }
  // Dotations de réserves par compte courant et par mois (date du mouvement)
  const dotations = new Map(); // `${compte}|${mois}` → montant mis de côté
  for (const d of db.lire(`
    SELECT compte_id, substr(date, 1, 7) AS mois, SUM(montant) AS montant
    FROM mouvements_reserve
    WHERE type = 'dotation' AND date BETWEEN ? AND ?
    GROUP BY compte_id, substr(date, 1, 7)`, [debut, fin])) {
    if (!estCourant.has(d.compte_id)) continue;
    dotations.set(`${d.compte_id}|${d.mois}`, d.montant);
  }
  const parAnnee = new Map();
  const provisionsDe = annee => {
    if (!parAnnee.has(annee)) parAnnee.set(annee, calculerProvisions(annee, 0, { avecEpargne: false }));
    return parAnnee.get(annee);
  };
  return courants.map(c => ({
    ...c,
    mois: listeMois.map(mois => {
      const f = flux.get(`${c.id}|${mois}`) ?? { revenus: 0, depenses: 0 };
      const reserves = dotations.get(`${c.id}|${mois}`) ?? 0;
      const m = Number(mois.slice(5, 7)) - 1;
      const provisions = somme(provisionsDe(Number(mois.slice(0, 4)))
        .filter(p => p.compte_id === c.id)
        .map(p => p.effet[m]));
      return { mois, ...f, provisions, reserves, dispo: f.revenus - f.depenses - provisions - reserves };
    }),
  }));
}
