import * as db from '../db.js';
import { euros } from '../outils.js';
import {
  calculerResteAVivre, moisCourant, moisTexte, moisDecale, formatMois,
} from '../provisions-calcul.js';

// Fonctions les plus utilisées : zone en haut de la page
// lien: null = fonction pas encore développée
const FONCTIONS_PRINCIPALES = [
  { titre: 'Nouvelle dépense',              lien: '#/operation' },
  { titre: 'Importer un relevé bancaire',   lien: '#/import-banque' },
  { titre: 'Suivi des opérations',          lien: '#/suivi' },
  { titre: 'Remboursements entre comptes',  lien: '#/virements' },
];

// Autres fonctions : zone en bas de la page
const AUTRES_FONCTIONS = [
  { titre: 'Gérer les comptes',             lien: '#/comptes' },
  { titre: 'Gérer les rubriques',           lien: '#/rubriques' },
  { titre: 'Gérer les dépenses rapides',    lien: '#/rapides' },
  { titre: 'Gérer les provisions',          lien: '#/provisions' },
  { titre: 'Gérer les réserves',            lien: '#/reserves' },
  { titre: 'Correspondances de libellés',   lien: '#/correspondances' },
  { titre: 'Préparer une nouvelle année',   lien: '#/annee' },
];

// Mois affichés dans « Argent disponible » : M-1 à M+3
const DECALAGES_MOIS = [-1, 0, 1, 2, 3];

function creer(balise, classe, texte) {
  const e = document.createElement(balise);
  if (classe) e.className = classe;
  if (texte !== undefined) e.textContent = texte;
  return e;
}

function carte(compte, principal) {
  const div = creer('div', principal ? 'carte principale' : 'carte');
  div.append(
    creer('div', 'nom', compte.nom),
    creer('div', compte.solde < 0 ? 'montant negatif' : 'montant', euros(compte.solde))
  );
  return div;
}

// Bouton de fonction : sans icône, texte centré, hauteur réduite
function tuile(f) {
  const t = creer(f.lien ? 'a' : 'div', f.lien ? 'tuile tuile-compacte' : 'tuile tuile-compacte bientot');
  if (f.lien) t.href = f.lien;
  else t.setAttribute('aria-disabled', 'true');
  t.append(creer('strong', null, f.titre));
  if (!f.lien) t.append(creer('span', 'badge', 'Bientôt'));
  return t;
}

const somme = t => t.reduce((s, x) => s + x, 0);

// Partage un montant (centimes) en n parts entières ; le reste va sur la dernière
function partager(montant, n) {
  const part = Math.trunc(montant / n);
  const parts = Array(n).fill(part);
  parts[n - 1] += montant - part * n;
  return parts;
}

// Mois d'une provision au format AAAA-MM, quel que soit le format stocké (AAAA, AAAA-MM ou AAAA-MM-JJ)
function normaliserMois(texte, finAnnee) {
  if (!texte) return null;
  const t = String(texte).trim();
  if (/^\d{4}$/.test(t)) return `${t}-${finAnnee ? '12' : '01'}`;
  return t.slice(0, 7);
}

/**
 * Argent disponible d'un mois, par compte courant actif :
 *   revenus − dépenses imputés sur le mois − provisions encore réservées sur le mois.
 * - Seules les opérations et provisions du compte courant lui-même sont comptées
 *   (les comptes épargne, même rattachés, sont exclus).
 * - Opérations réalisées et prévues ; pour un échelonnement, la quote-part du mois.
 * - La part d'une dépense prise dans une réserve est exclue.
 * - Provisions actives, y compris « à venir » : on retire la partie pas encore dépensée.
 *   Mensuelle : montant du mois − dépenses du mois ; un mois passé est libéré (0).
 *   Annuelle : 1/12 par mois − dépenses du mois, dans la limite de ce qui reste sur l'année ;
 *   libérée à la fin de son année.
 * Renvoie [{ id, nom, mois: [{ mois, revenus, depenses, provisions, dispo }] }]
 */
function calculerArgentDisponible(listeMois, moisEnCours) {
  const courants = db.lire(
    "SELECT id, nom FROM comptes WHERE actif = 1 AND type = 'Courant' ORDER BY ordre_affichage, nom");
  if (courants.length === 0) return [];
  const estCourant = new Set(courants.map(c => c.id));
  const anneeEnCours = Number(moisEnCours.slice(0, 4));
  const parents = new Map(db.lire('SELECT id, parent_id FROM rubriques').map(r => [r.id, r.parent_id]));

  // Années touchées par l'affichage (les provisions annuelles se calculent sur l'année entière)
  const annees = [...new Set(listeMois.map(m => Number(m.slice(0, 4))))];
  const debut = `${Math.min(...annees)}-01-01`;
  const fin = `${Math.max(...annees)}-12-01`;

  // Provisions actives des comptes courants
  const provisions = db.lire(
    'SELECT id, compte_id, rubrique_id, type, montant, mois_debut, mois_fin FROM provisions WHERE actif = 1')
    .filter(p => estCourant.has(p.compte_id))
    .map(p => ({
      ...p,
      debut: normaliserMois(p.mois_debut, false),
      fin: normaliserMois(p.mois_fin, true),
      depenses: new Map(), // 'AAAA-MM' → montant dépensé (positif)
    }))
    .filter(p => p.debut);
  const couvre = (p, mois) => p.debut <= mois && (p.fin === null || p.fin >= mois);
  const index = new Map(); // `${compte}|${rubrique}` → provisions
  for (const p of provisions) {
    const cle = `${p.compte_id}|${p.rubrique_id}`;
    if (!index.has(cle)) index.set(cle, []);
    index.get(cle).push(p);
  }

  // Lignes des comptes courants (hors part réserve) sur les années concernées
  const flux = new Map(); // `${compte}|${mois}` → { revenus, depenses }
  const lignes = db.lire(`
    SELECT o.compte_id, l.rubrique_id, l.montant, substr(l.mois_imputation, 1, 7) AS mois
    FROM lignes_operation l
    JOIN operations o ON o.id = l.operation_id
    WHERE l.reserve_id IS NULL AND l.mois_imputation BETWEEN ? AND ?`, [debut, fin]);
  for (const l of lignes) {
    if (!estCourant.has(l.compte_id)) continue;
    const cle = `${l.compte_id}|${l.mois}`;
    const f = flux.get(cle) ?? { revenus: 0, depenses: 0 };
    if (l.montant > 0) f.revenus += l.montant; else f.depenses -= l.montant;
    flux.set(cle, f);
    // Rattachement à la provision la plus précise qui couvre ce mois
    for (let r = l.rubrique_id; r != null; r = parents.get(r)) {
      const p = index.get(`${l.compte_id}|${r}`)?.find(q => couvre(q, l.mois));
      if (p) {
        p.depenses.set(l.mois, (p.depenses.get(l.mois) ?? 0) - l.montant);
        break;
      }
    }
  }

  // Reports en réserve du non-consommé des provisions annuelles
  const reports = new Map();
  for (const r of db.lire(`
    SELECT provision_id, annee_provision, SUM(montant) AS total FROM mouvements_reserve
    WHERE type = 'report' AND provision_id IS NOT NULL GROUP BY provision_id, annee_provision`)) {
    reports.set(`${r.provision_id}|${r.annee_provision}`, r.total);
  }

  const pad = n => String(n).padStart(2, '0');
  const moisDeLAnnee = annee => Array.from({ length: 12 }, (_, k) => `${annee}-${pad(k + 1)}`);

  // Partie encore réservée d'une provision sur un mois
  function reserveSurMois(p, mois) {
    if (!couvre(p, mois)) return 0;
    const depense = Math.max(0, p.depenses.get(mois) ?? 0);
    if (p.type === 'mensuelle') {
      if (mois < moisEnCours) return 0; // mois terminé : provision libérée
      return Math.max(0, p.montant - depense);
    }
    const annee = Number(mois.slice(0, 4));
    if (annee < anneeEnCours) return 0; // année terminée : provision libérée
    const tousMois = moisDeLAnnee(annee);
    const parts = partager(p.montant, 12);
    const depenseAn = somme(tousMois.map(m => (couvre(p, m) ? Math.max(0, p.depenses.get(m) ?? 0) : 0)));
    const nonConsomme = Math.max(0, p.montant - depenseAn - (reports.get(`${p.id}|${annee}`) ?? 0));
    const k = Number(mois.slice(5, 7)) - 1;
    return Math.min(Math.max(0, parts[k] - depense), nonConsomme);
  }

  return courants.map(c => ({
    ...c,
    mois: listeMois.map(mois => {
      const f = flux.get(`${c.id}|${mois}`) ?? { revenus: 0, depenses: 0 };
      const prov = somme(provisions.filter(p => p.compte_id === c.id).map(p => reserveSurMois(p, mois)));
      return { mois, ...f, provisions: prov, dispo: f.revenus - f.depenses - prov };
    }),
  }));
}

export function afficherAccueil(conteneur) {
  // Structure fixe uniquement : les données sont insérées avec textContent
  conteneur.innerHTML = `
    <style>
      .tuile.tuile-compacte { flex-direction: row; flex-wrap: wrap; justify-content: center; align-items: center;
                              text-align: center; gap: 6px; padding: 10px 12px; min-height: 0; }
      .tuiles.tuiles-centrees { display: flex; flex-wrap: wrap; justify-content: center; }
      .tuiles.tuiles-centrees .tuile { flex: 0 1 240px; }
      .table-dispo { table-layout: fixed; }
      .table-dispo th, .table-dispo td { padding: 8px 10px; }
      .table-dispo th:first-child, .table-dispo td:first-child { width: 22%; }
      .table-dispo td.num { font-size: 1.1em; font-weight: 700; }
      .table-dispo .mois-courant { background: color-mix(in srgb, var(--accent) 10%, transparent); }
      .table-dispo th.mois-courant { color: var(--accent); }
    </style>
    <section>
      <div class="tuiles tuiles-centrees" data-ref="tuiles-principales"></div>
    </section>
    <section data-ref="section-dispo">
      <h2>Argent disponible</h2>
      <div class="defilement">
        <table class="table-dispo">
          <thead><tr data-ref="entete-dispo"></tr></thead>
          <tbody data-ref="corps-dispo"></tbody>
        </table>
      </div>
    </section>
    <section>
      <h2>Soldes actuels</h2>
      <p class="message" data-ref="vide" hidden>Aucun compte actif. Commence par « Gérer les comptes ».</p>
      <div class="groupes" data-ref="groupes"></div>
    </section>
    <section>
      <div class="tuiles" data-ref="tuiles"></div>
    </section>`;

  const $ = ref => conteneur.querySelector(`[data-ref="${ref}"]`);

  // ---------- Argent disponible (M-1 à M+3) ----------
  const now = moisCourant();
  const moisEnCours = moisTexte(now.annee, now.mois);
  const listeMois = DECALAGES_MOIS.map(n => moisDecale(moisEnCours, n));
  const dispo = calculerArgentDisponible(listeMois, moisEnCours);
  $('section-dispo').hidden = dispo.length === 0;

  $('entete-dispo').append(creer('th', null, 'Compte'));
  for (const mois of listeMois) {
    const courant = mois === moisEnCours;
    $('entete-dispo').append(creer('th', courant ? 'num mois-courant' : 'num',
      courant ? `${formatMois(mois)} (en cours)` : formatMois(mois)));
  }
  for (const c of dispo) {
    const tr = document.createElement('tr');
    tr.append(creer('td', 'fort', c.nom));
    for (const x of c.mois) {
      let classe = x.dispo < 0 ? 'num negatif' : 'num';
      if (x.mois === moisEnCours) classe += ' mois-courant';
      const td = creer('td', classe, euros(x.dispo));
      td.title = `Revenus ${euros(x.revenus)} · dépenses ${euros(-x.depenses)} · provisions ${euros(-x.provisions)}`;
      tr.append(td);
    }
    $('corps-dispo').append(tr);
  }

  // ---------- Soldes actuels ----------
  // Solde = solde initial + opérations réalisées après la date du solde initial
  const comptes = db.lire(`
    SELECT c.id, c.nom, c.type, c.compte_rattachement_id,
           c.solde_initial + COALESCE(SUM(o.montant_total), 0) AS solde
    FROM comptes c
    LEFT JOIN operations o
           ON o.compte_id = c.id
          AND o.statut = 'realisee'
          AND (c.date_solde_initial IS NULL OR o.date_banque > c.date_solde_initial)
    WHERE c.actif = 1 AND c.type <> 'Externe'
    GROUP BY c.id
    ORDER BY c.ordre_affichage, c.nom`);

  // Reste à vivre du mois, par compte courant
  const resteAVivre = new Map(calculerResteAVivre().map(r => [r.id, r]));

  // Un groupe par compte courant actif, puis ses comptes épargne
  const groupes = new Map();
  for (const c of comptes) {
    if (c.type === 'Courant') groupes.set(c.id, { id: c.id, titre: c.nom, comptes: [c], orphelin: false });
  }
  const orphelins = { id: null, titre: 'Non rattachés', comptes: [], orphelin: true };
  for (const c of comptes) {
    if (c.type === 'Courant') continue;
    (groupes.get(c.compte_rattachement_id) ?? orphelins).comptes.push(c);
  }
  const liste = [...groupes.values()];
  if (orphelins.comptes.length > 0) liste.push(orphelins);

  $('vide').hidden = liste.length > 0;

  for (const g of liste) {
    const total = g.comptes.reduce((somme, c) => somme + c.solde, 0);
    const bloc = creer('div', g.orphelin ? 'groupe orphelin' : 'groupe');
    const entete = creer('div', 'entete-groupe');
    entete.append(
      creer('h3', null, g.titre),
      creer('span', total < 0 ? 'total-groupe negatif' : 'total-groupe', euros(total))
    );
    bloc.append(entete);
    if (g.orphelin) {
      bloc.append(creer('p', 'discret', 'Rattache ces comptes à un compte courant dans « Gérer les comptes ».'));
    } else {
      const rav = resteAVivre.get(g.id);
      if (rav) {
        const ligne = creer('p', 'reste-a-vivre');
        ligne.append(
          document.createTextNode('Reste à vivre ce mois : '),
          creer('strong', rav.reste < 0 ? 'negatif' : null, euros(rav.reste)));
        ligne.title = `Solde ${euros(rav.solde)} · prévues ${euros(rav.prevues)} · provisions ${euros(-rav.provisions)}`;
        bloc.append(ligne);
      }
    }
    const cartes = creer('div', 'cartes');
    g.comptes.forEach((c, i) => cartes.append(carte(c, !g.orphelin && i === 0)));
    bloc.append(cartes);
    $('groupes').append(bloc);
  }

  // ---------- Tuiles ----------
  for (const f of FONCTIONS_PRINCIPALES) $('tuiles-principales').append(tuile(f));
  for (const f of AUTRES_FONCTIONS) $('tuiles').append(tuile(f));
}
