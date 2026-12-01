export const prefix = '/demo/change-reports'
const tokenKey = 'ban-report-demo-token'
let tokenRevision = 0
window.addEventListener('demo-token-changed', () => {
  tokenRevision++
})
export const labels = {
  address: 'Adresse',
  toponym: 'Toponyme',
  district: 'Commune',
  create: 'Création',
  update: 'Modification',
  disable: 'Désactivation',
}
const statuses = {
  pending: 'En attente',
  processing: 'Traitement en cours',
  success: 'Terminé',
  partial: 'Partiellement terminé',
  error: 'Échec',
  obsolete: 'Obsolète',
  conflict: 'En conflit',
}

export function element(tag, text, className) {
  const node = document.createElement(tag)
  if (text !== undefined) node.textContent = String(text)
  if (className) node.className = className
  return node
}

export function token() {
  return sessionStorage.getItem(tokenKey) || ''
}

export function initialize() {
  const view = location.pathname.split('/').filter(Boolean).at(-1)
  const page = ['reports', 'report', 'exports'].includes(view) ? view : 'submit'
  const template = document.querySelector(`#${page}-view`)
  document.querySelector('#page').append(template.content.cloneNode(true))
  document.title = `${document.querySelector('h1').textContent} — Démonstration BAN`
  for (const link of document.querySelectorAll('.fr-nav__link')) {
    if (link.pathname.endsWith(`/${page}`)) link.setAttribute('aria-current', 'page')
  }
  const input = document.querySelector('#token')
  const update = () => {
    input.value = token()
    document.querySelector('#token-state').textContent = token()
      ? 'token renseigné'
      : 'token non renseigné'
  }
  document.querySelector('#token-form').addEventListener('submit', (event) => {
    event.preventDefault()
    sessionStorage.setItem(tokenKey, input.value.trim())
    update()
    document.querySelector('#token-feedback').textContent = 'Token enregistré pour cet onglet.'
    window.dispatchEvent(new Event('demo-token-changed'))
  })
  document.querySelector('#forget-token').addEventListener('click', () => {
    sessionStorage.removeItem(tokenKey)
    update()
    document.querySelector('#token-feedback').textContent = 'Token effacé.'
    window.dispatchEvent(new Event('demo-token-changed'))
  })
  update()
  return page
}

export function badge(status) {
  const kind = {
    success: 'success',
    error: 'error',
    conflict: 'warning',
    partial: 'warning',
    pending: 'info',
    processing: 'info',
  }[status]
  return element('p', statuses[status] || status, `fr-badge${kind ? ` fr-badge--${kind}` : ''}`)
}

export function table(caption, headers, rows) {
  const wrapper = element('div', undefined, 'fr-table fr-table--bordered')
  const scroll = element('div', undefined, 'fr-table__wrapper')
  const container = element('div', undefined, 'fr-table__container')
  const content = element('div', undefined, 'fr-table__content')
  const node = element('table', undefined, 'demo-table')
  node.append(element('caption', caption))
  const head = element('tr')
  for (const header of headers) {
    const th = element('th', header)
    th.scope = 'col'
    head.append(th)
  }
  const thead = element('thead')
  thead.append(head)
  node.append(thead)
  const tbody = element('tbody')
  for (const cells of rows) {
    const row = element('tr')
    for (const cell of cells) {
      const td = element('td')
      td.append(cell instanceof Node ? cell : document.createTextNode(String(cell)))
      row.append(td)
    }
    tbody.append(row)
  }
  node.append(tbody)
  content.append(node)
  container.append(content)
  scroll.append(container)
  wrapper.append(scroll)
  return wrapper
}

export function metadata(entries) {
  const dl = element('dl', undefined, 'demo-metadata')
  for (const [label, value] of entries) {
    dl.append(element('dt', label), element('dd', value ?? 'Non précisé'))
  }
  return dl
}

export function message(error) {
  const area = document.querySelector('#message')
  area.replaceChildren()
  area.hidden = !error
  if (!error) return
  const box = element('div', undefined, 'fr-alert fr-alert--error')
  box.append(
    element('h2', 'La demande n’a pas abouti', 'fr-alert__title'),
    element('p', error.message || 'Une erreur est survenue. Réessayez.'),
  )
  area.append(box)
}

export async function api(url, options = {}, binary = false) {
  if (!token()) throw new Error('Renseignez votre token dans « Accès producteur ».')
  const revision = tokenRevision
  const response = await fetch(url, {
    ...options,
    headers: {
      ...options.headers,
      Authorization: `Bearer ${token()}`,
    },
    cache: 'no-store',
  })
  if (revision !== tokenRevision) {
    throw new Error('Le token a changé. Relancez votre demande avec le token sélectionné.')
  }
  if (!response.ok) {
    const errors = {
      400: 'Vérifiez les informations saisies.',
      401: 'Le token est absent, invalide ou révoqué.',
      403: 'Ce token ne dispose pas du droit nécessaire.',
      404: 'Ressource introuvable ou inaccessible avec ce token.',
      409: 'Le résultat n’est pas encore disponible en téléchargement local.',
      413: 'Le fichier dépasse la limite de 20 Mio.',
      415: 'Le format du fichier n’est pas accepté.',
      503: 'Le service est temporairement indisponible. Réessayez.',
    }
    throw new Error(errors[response.status] || 'Le service n’a pas pu traiter la demande.')
  }
  if (binary) return response.blob()
  return (await response.json()).response
}
