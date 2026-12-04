document.documentElement.dataset.theme = localStorage.getItem('hm_theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
