/**
 * KOV Motion & UX Engine v8.0
 * - Quiet, zero-bounce feedback transitions
 * - Honest navigation top bar (only for real page navigations / non-AJAX forms)
 * - Automatic keyboard accessibility (Enter/Space) for [role="button"] elements
 */
(function (window, document) {
  'use strict';

  function initLaserBar() {
    var bar = document.getElementById('topLaserBar');
    if (!bar) return;

    document.addEventListener('click', function (e) {
      var link = e.target.closest('a[href]');
      if (!link || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      var href = link.getAttribute('href') || '';
      if (!href || href.startsWith('#') || href.startsWith('javascript:') || link.target === '_blank' || link.hasAttribute('download')) {
        return;
      }
      bar.classList.remove('is-done');
      bar.classList.add('is-loading');
    });

    document.addEventListener('submit', function (e) {
      var form = e.target;
      if (!form || form.dataset.kovAjax === 'true') return;
      setTimeout(function () {
        if (e.defaultPrevented) return;
        bar.classList.remove('is-done');
        bar.classList.add('is-loading');
      }, 0);
    });

    window.addEventListener('pageshow', function () {
      bar.classList.remove('is-loading');
      bar.classList.add('is-done');
    });
  }

  function initAccessibleRoleButtons() {
    var btns = document.querySelectorAll('[role="button"][onclick]');
    btns.forEach(function (el) {
      if (!el.hasAttribute('tabindex')) {
        el.setAttribute('tabindex', '0');
      }
      if (!el.dataset.kovKeyBound) {
        el.dataset.kovKeyBound = '1';
        el.addEventListener('keydown', function (e) {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            el.click();
          }
        });
      }
    });
  }

  function boot() {
    initLaserBar();
    initAccessibleRoleButtons();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  window.KovMotion = {
    refresh: boot,
    loading: function () {
      var bar = document.getElementById('topLaserBar');
      if (bar) {
        bar.classList.remove('is-done');
        bar.classList.add('is-loading');
      }
    },
    done: function () {
      var bar = document.getElementById('topLaserBar');
      if (bar) {
        bar.classList.remove('is-loading');
        bar.classList.add('is-done');
      }
    }
  };
})(window, document);
