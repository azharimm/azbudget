/**
 * Registers `/sw.js` and exposes safe update application without clearing
 * IndexedDB drafts.
 */
export function registerServiceWorker(onUpdateWaiting: (waiting: ServiceWorker) => void): () => void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return () => {}
  }

  let active = true
  let refreshing = false
  const hadController = Boolean(navigator.serviceWorker.controller)

  const onControllerChange = () => {
    // Only reload when replacing an existing controller (explicit SW update),
    // never during first-time registration + clients.claim().
    if (!hadController || refreshing) return
    refreshing = true
    window.location.reload()
  }
  navigator.serviceWorker.addEventListener('controllerchange', onControllerChange)

  navigator.serviceWorker
    .register('/sw.js', { scope: '/' })
    .then((registration) => {
      if (!active) return
      if (registration.waiting && navigator.serviceWorker.controller) {
        onUpdateWaiting(registration.waiting)
      }
      registration.addEventListener('updatefound', () => {
        const installing = registration.installing
        if (!installing) return
        installing.addEventListener('statechange', () => {
          if (installing.state === 'installed' && navigator.serviceWorker.controller && registration.waiting) {
            onUpdateWaiting(registration.waiting)
          }
        })
      })
    })
    .catch(() => {
      // Ignore registration failure in unsupported/restricted environments.
    })

  return () => {
    active = false
    navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange)
  }
}
