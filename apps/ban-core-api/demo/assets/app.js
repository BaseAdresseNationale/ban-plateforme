import {
  api,
  badge,
  element,
  initialize,
  labels,
  message,
  metadata,
  prefix,
  table,
} from './common.js'
import { comparison, displayValue, operationTotal, operations, types } from './models.js'

const page = initialize()
const $ = (selector) => document.querySelector(selector)
let timer
let revision = 0

function stop() {
  revision++
  clearTimeout(timer)
}

window.addEventListener('pagehide', stop)
window.addEventListener('demo-token-changed', () => {
  stop()
  message()
  for (const area of document.querySelectorAll('section[aria-live]')) area.replaceChildren()
  if ($('#more')) $('#more').hidden = true
})

function form(selector, action) {
  $(selector).addEventListener('submit', (event) => {
    event.preventDefault()
    void perform($(selector), action)
  })
}

async function perform(container, action) {
  message()
  const buttons = [...container.querySelectorAll('button')]
  buttons.forEach((button) => {
    button.disabled = true
  })
  container.setAttribute('aria-busy', 'true')
  try {
    await action()
  } catch (error) {
    message(error)
  } finally {
    container.removeAttribute('aria-busy')
    buttons.forEach((button) => {
      button.disabled = false
    })
  }
}

function remember(key, value) {
  const url = new URL(location.href)
  url.searchParams.set(key, value)
  history.replaceState(null, '', url)
}

function jobHeader(area, title, job) {
  area.replaceChildren(element('h2', title, 'fr-h3'), badge(job.status))
  area.append(
    metadata([
      ['Identifiant', job.id],
      ['Dernière mise à jour', job.updatedAt],
    ]),
  )
}

function errors(area, entries) {
  if (!entries.length) return
  area.append(
    table(
      'Erreurs de traitement',
      ['Ligne / groupe', 'Erreur'],
      entries.map((error) => [error.row === 0 ? 'Fichier' : error.row, error.message]),
    ),
  )
}

async function follow(kind, id) {
  stop()
  const current = revision
  const area = $(`#${kind}-result`)
  $(`#${kind}-id`).value = id
  remember(kind, id)
  const poll = async () => {
    try {
      const path = kind === 'import' ? 'imports' : 'exports'
      const job = await api(`/api/change-reports/${path}/${encodeURIComponent(id)}`)
      if (current !== revision) return
      jobHeader(area, kind === 'import' ? 'Traitement du fichier' : 'Génération de l’export', job)
      if (['pending', 'processing'].includes(job.status)) {
        area.append(element('p', 'Actualisation automatique toutes les deux secondes.'))
        timer = setTimeout(poll, 2000)
        return
      }
      if (kind === 'import') {
        const summary = await api(`${prefix}/imports/${encodeURIComponent(id)}/summary`)
        if (current !== revision) return
        area.append(element('h3', 'Bilan des propositions enregistrées', 'fr-h4'))
        area.append(
          table(
            'Nouveaux signalements',
            ['Proposition', 'Adresses', 'Toponymes', 'Communes', 'Total'],
            operations.map((operation) => [
              labels[operation],
              ...types.map((type) => summary.newReports[type][operation]),
              operationTotal(summary.newReports, operation),
            ]),
          ),
        )
        area.append(
          metadata([
            ['Nouveaux signalements', summary.newCount],
            ['Propositions déjà connues', summary.alreadyKnown],
            ['Erreurs de traitement', summary.errors.length],
          ]),
        )
        area.append(
          element(
            'p',
            'Les lignes multipositions sont regroupées. Les propositions ' +
              'déjà connues ne sont pas recréées. Aucune correction n’a été appliquée à la BAN.',
          ),
        )
        errors(area, summary.errors)
      } else if (job.status === 'success') {
        area.append(
          metadata([
            ['Signalements exportés', job.report.stats.count],
            ['Date de la photographie', job.report.snapshotAt],
          ]),
        )
        if (!['local', 'both'].includes(job.report.output.storage)) {
          area.append(element('p', 'Cet export ne possède pas de fichier local téléchargeable.'))
          return
        }
        const download = element('button', 'Télécharger le fichier NDJSON', 'fr-btn fr-mt-2w')
        download.type = 'button'
        download.addEventListener('click', () => {
          void perform(area, async () => {
            const urlPath = `${prefix}/exports/${encodeURIComponent(id)}/download`
            const blob = await api(urlPath, {}, true)
            if (current !== revision) return
            const link = element('a')
            const url = URL.createObjectURL(blob)
            link.href = url
            link.download = `signalements-${job.exportType}-${id}.ndjson`
            document.body.append(link)
            link.click()
            link.remove()
            setTimeout(() => URL.revokeObjectURL(url), 1000)
          })
        })
        area.append(download)
      } else {
        area.append(element('p', 'La génération a échoué. Vous pouvez demander un nouvel export.'))
      }
    } catch (error) {
      if (current === revision) message(error)
    }
  }
  await poll()
}

if (page === 'submit') {
  form('#upload-form', async () => {
    const file = $('#csv').files[0]
    if (file.size > 20 * 1024 * 1024) throw new Error('Le fichier dépasse la limite de 20 Mio.')
    const job = await api('/api/change-reports/imports', {
      method: 'POST',
      headers: { 'Content-Type': 'text/csv' },
      body: file,
    })
    await follow('import', job.id)
  })
  form('#import-form', () => follow('import', $('#import-id').value.trim()))
  const id = new URL(location.href).searchParams.get('import')
  if (id) void follow('import', id)
}

if (page === 'reports') {
  let cursor
  let selection
  let items = []
  let requestVersion = 0
  const show = async (reset) => {
    const version = ++requestVersion
    if (reset) {
      selection = {
        commune: $('#commune').value.trim().toUpperCase(),
        status: $('#report-status').value,
      }
      cursor = undefined
      items = []
    }
    const query = new URLSearchParams({ commune_insee: selection.commune, limit: '50' })
    if (selection.status) query.set('status', selection.status)
    if (cursor) query.set('cursor', cursor)
    const result = await api(`/api/change-reports?${query}`)
    if (version !== requestVersion) return
    cursor = result.nextCursor
    items.push(...result.items)
    const area = $('#list-result')
    area.replaceChildren(element('h2', `${items.length} signalement(s) affiché(s)`, 'fr-h3'))
    if (!items.length) area.append(element('p', 'Aucun signalement ne correspond à la recherche.'))
    else
      area.append(
        table(
          `Signalements de la commune ${selection.commune}`,
          ['Signalement', 'Objet', 'Proposition', 'Statut', 'Source'],
          items.map((item) => {
            const link = element('a', item.id, 'fr-link demo-id')
            link.href = `${prefix}/report?id=${encodeURIComponent(item.id)}`
            return [
              link,
              labels[item.type],
              labels[item.operation],
              badge(item.status),
              item.sourceId,
            ]
          }),
        ),
      )
    $('#more').hidden = !cursor
  }
  window.addEventListener('demo-token-changed', () => {
    requestVersion++
  })
  form('#list-form', () => show(true))
  $('#more').addEventListener('click', () => {
    void perform($('#page'), () => show(false))
  })
}

if (page === 'report') {
  const fieldLabels = {
    id: 'Identifiant de l’objet',
    labels: 'Libellés',
    number: 'Numéro',
    suffix: 'Suffixe',
    certified: 'Certification',
    positions: 'Positions',
    geometry: 'Localisation',
    inseeCode: 'Code INSEE',
    districtID: 'Commune',
    mainToponymID: 'Toponyme principal',
    secondaryToponymIDs: 'Toponymes secondaires',
    postalCodes: 'Code postal',
    updatedAt: 'Date métier',
    status: 'État de l’objet',
    historicalDistrictID: 'Commune historique',
    historicalInseeCode: 'Code INSEE historique',
  }
  const show = async () => {
    const id = $('#report-id').value.trim()
    const report = await api(`/api/change-reports/${encodeURIComponent(id)}`)
    remember('id', id)
    const area = $('#report-result')
    const title = `${labels[report.operation]} — ${labels[report.type]}`
    area.replaceChildren(
      element('h2', title, 'fr-h3'),
      badge(report.status),
      metadata([
        ['Signalement', report.id],
        ['Objet ciblé', report.targetId],
        ['Source', report.sourceId],
        ['Auteur déclaré', report.author],
        ['Révision', report.revision],
        ['Date du signalement', report.reportedAt],
        ['Réception', report.receivedAt],
        ['Dernière mise à jour', report.updatedAt],
      ]),
    )
    area.append(
      element('h3', 'Comparer les valeurs', 'fr-h4'),
      element(
        'p',
        'La référence est celle conservée à la soumission. Elle ne représente pas ' +
          'nécessairement la BAN actuelle. Les lignes marquées « Différence » divergent de cette ' +
          'référence ; une évolution BAN indépendante peut aussi y apparaître.',
      ),
    )
    if (!report.base) area.append(element('p', 'L’objet était absent à la soumission.'))
    if (!report.proposal) area.append(element('p', 'Aucune projection proposée n’est disponible.'))
    area.append(
      table(
        'Référence de soumission et proposition calculée',
        ['Champ', 'Référence à la soumission', 'Proposition calculée', 'Comparaison'],
        comparison(report.base, report.proposal).map((row) => [
          fieldLabels[row.key] || row.key,
          element('pre', displayValue(row.before)),
          element('pre', displayValue(row.after)),
          row.changed ? 'Différence' : 'Identique',
        ]),
      ),
    )
    for (const row of area.querySelectorAll('tbody tr')) {
      if (row.lastElementChild.textContent === 'Différence') row.classList.add('demo-changed')
    }
    const details = element('details')
    details.append(
      element('summary', 'Voir les changements demandés à la soumission'),
      element('pre', displayValue(report.submittedChanges || report.changes)),
    )
    area.append(details)
  }
  form('#report-form', show)
  const id = new URL(location.href).searchParams.get('id')
  if (id) {
    $('#report-id').value = id
    void perform($('#report-form'), show)
  }
}

if (page === 'exports') {
  form('#export-form', async () => {
    const departments = $('#departments').value.replaceAll(/\s/g, '').toUpperCase()
    const kind = $('#export-kind').value
    const job = await api(`/api/data/change-reports/${kind}/${encodeURIComponent(departments)}`)
    await follow('export', job.id)
  })
  form('#export-search-form', () => follow('export', $('#export-id').value.trim()))
  const id = new URL(location.href).searchParams.get('export')
  if (id) void follow('export', id)
}
