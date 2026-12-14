// The colour theme follows the system. A choice stored by the old theme control is cleared, so nobody stays stuck in it.
try { localStorage.removeItem('theme') } catch {}
