(function(window) {
  'use strict';

  function applyTheme(theme) {
    var root = document.documentElement;
    if (theme === 'pastel-sage') {
      root.setAttribute('data-theme', 'pastel-sage');
    } else {
      root.removeAttribute('data-theme');
    }
    var sidebarText = document.getElementById('themeSidebarText');
    if (sidebarText) {
      sidebarText.textContent = theme === 'pastel-sage' ? 'Nuansa Linen' : 'Nuansa Pastel';
    }
  }

  try {
    var saved = localStorage.getItem('kov_theme');
    if (saved === 'dark') {
      saved = 'light';
      localStorage.setItem('kov_theme', 'light');
    }
    applyTheme(saved === 'pastel-sage' ? 'pastel-sage' : 'light');
  } catch (e) {}

  window.toggleKovTheme = function() {
    var isAlt = document.documentElement.getAttribute('data-theme') === 'pastel-sage';
    var next = isAlt ? 'light' : 'pastel-sage';
    try {
      localStorage.setItem('kov_theme', next);
    } catch (e) {}
    applyTheme(next);
  };
})(window);
