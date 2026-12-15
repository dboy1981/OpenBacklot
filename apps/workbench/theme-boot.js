// Apply the saved theme before first paint (loaded synchronously in <head>).
try {
  const saved = localStorage.getItem('openbacklot.theme');
  if (saved === 'light' || saved === 'dark') document.documentElement.dataset.theme = saved;
} catch {}
