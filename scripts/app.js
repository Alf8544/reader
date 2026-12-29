// Android-only additions: the phone's Back button closes things step by step instead of quitting the app.
(function () {
  function visible(sel) { var el = document.querySelector(sel); return el && !el.classList.contains('hidden'); }
  function setup() {
    var C = window.Capacitor;
    var App = C && C.Plugins && C.Plugins.App;
    if (!App || !App.addListener) return;
    App.addListener('backButton', function () {
      var esc = function () { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); };
      if (visible('#lightbox')) { document.querySelector('#lightbox').classList.add('hidden'); return; }
      if (!document.querySelector('.sheet:not(.hidden)') && visible('#scrim')) { document.querySelector('#scrim').click(); return; }
      if (document.querySelector('.sheet:not(.hidden)')) { document.querySelector('#scrim').click(); return; }
      if (visible('#selBar')) { var x = document.querySelector('#selBar button:last-child'); if (x) x.click(); return; }
      if (visible('#hlView')) { document.querySelector('#hlBack').click(); return; }
      if (visible('#reader')) {
        if (!document.body.classList.contains('ui-off')) { document.body.classList.add('ui-off'); return; }
        document.querySelector('#backBtn').click(); return;
      }
      App.exitApp();
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', setup); else setup();
})();
