// Pre-paint: apply a stored light, dark or linen choice; with none, the page follows the system.
try {
  const theme = localStorage.getItem('theme')
  if (theme === 'light' || theme === 'dark' || theme === 'linen') document.documentElement.dataset.theme = theme
} catch {}
