import * as db from './db.js';

export const TYPES_PROVISION = [
  { valeur: 'mensuelle', libelle: 'Mensuelle' },
  { valeur: 'annuelle',  libelle: 'Annuelle' },
];

// Mois courant : { annee: 2026, mois: 0 à 11 }
export function moisCourant() {
  const d = new Date();
  return { annee: d.getFullYear(), mois: d.getMonth() };
}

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
 * Calcule toutes les provisions actives d'une année.
 * moisAnalyse : 0 à 11, le mois pour lequel on calcule « restantMois ».
 * Pour chaque provision, renvoie (tableaux de 12 mois, en centimes) :
 *   prevu    : provision du mois
 *   depenses : dépenses nettes imputées sur le mois
 *   charge   : coût retenu pour le mois (lissé pour une annuelle)
 *   restant  : provision encore disponible sur le mois
 * et sur l'année :
 *   prevuAn, depenseAn
 *   restantAnnee  : annuelle → provision − dépensé ; mensuelle → restant du mois en cours et des mois à venir
 *   depassementAn : dépenses au-delà de la provision
 */
export function calculerProvisions(annee, moisAnalyse) {
  const now = moisCourant();
  // Premier mois sur lequel répartir un dépassement annuel
  const debutRestant = annee === now.annee ? now.mois : (annee < now.annee ? 11 : 0);
  // Premier mois encore « ouvert » (les reliquats des mois passés sont libérés)
  const debutOuvert = annee === now.annee ? now.mois : (annee < now.annee ? 12 : 0);

  const monde = chargerMondes();
  const parents = new Map(db.lire('SELECT id, parent_id FROM rubriques').map(r => [r.id, r.parent_id]));
  const provisions = db.lire(`
    SELECT id, compte_id, rubrique_id, type, montant, annee_debut, annee_fin
    FROM provisions
    WHERE actif = 1 AND annee_debut <= ? AND (annee_fin IS NULL OR annee_fin >= ?)`, [annee, annee]);

  const index = new Map();
  for (const p of provisions) {
    p.depenses = Array(12).fill(0);
    index.set(`${p.compte_id}|${p.rubrique_id}`, p);
  }

  // Chaque ligne va à la provision la plus précise de son monde (sa rubrique, puis ses parents)
  const lignes = db.lire(`
    SELECT l.rubrique_id, l.montant, l.mois_imputation, o.compte_id
    FROM lignes_operation l
    JOIN operations o ON o.id = l.operation_id
    WHERE l.mois_imputation BETWEEN ? AND ?`, [`${annee}-01-01`, `${annee}-12-01`]);
  for (const l of lignes) {
    const w = monde.get(l.compte_id);
    if (!w) continue;
    const m = Number(l.mois_imputation.slice(5, 7)) - 1;
    for (let r = l.rubrique_id; r != null; r = parents.get(r)) {
      const p = index.get(`${w}|${r}`);
      if (p) {
        p.depenses[m] -= l.montant; // une dépense (négative) devient un montant dépensé positif
        break;
      }
    }
  }

  for (const p of provisions) {
    const d = p.depenses;
    p.depenseAn = somme(d);

    if (p.type === 'mensuelle') {
      p.prevu = Array(12).fill(p.montant);
      p.charge = d.map(x => Math.max(p.montant, x));
      p.restant = d.map(x => Math.max(0, p.montant - x));
      p.prevuAn = p.montant * 12;
      p.restantAn = null;
      p.restantAnnee = somme(p.restant.slice(debutOuvert));
      p.depassementAn = somme(d.map(x => Math.max(0, x - p.montant)));
    } else {
      p.prevu = partager(p.montant, 12);
      p.charge = [...p.prevu];
      const exces = p.depenseAn - p.montant;
      if (exces > 0) { // dépassement réparti sur le mois en cours et les mois restants
        const parts = partager(exces, 12 - debutRestant);
        parts.forEach((x, k) => { p.charge[debutRestant + k] += x; });
      }
      p.prevuAn = p.montant;
      p.restantAn = Math.max(0, p.montant - p.depenseAn);
      p.restant = d.map((x, m) => Math.min(Math.max(0, p.charge[m] - x), p.restantAn));
      p.restantAnnee = p.restantAn;
      p.depassementAn = Math.max(0, exces);
    }
    p.restantMois = p.restant[moisAnalyse];
  }
  return provisions;
}

/**
 * Reste à vivre du mois en cours, pour chaque compte courant actif :
 * solde actuel + opérations prévues non passées (imputées jusqu'au mois en cours) − provisions restantes du mois
 */
export function calculerResteAVivre() {
  const { annee, mois } = moisCourant();
  const finMois = `${annee}-${String(mois + 1).padStart(2, '0')}-01`;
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