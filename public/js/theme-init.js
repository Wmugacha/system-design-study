// Runs before first paint (classic script, not a module) so a saved theme
// choice applies without a flash. Kept in its own file so the site works
// under a Content-Security-Policy that forbids inline scripts.
(function () {
  try {
    var saved = localStorage.getItem('sds.theme');
    if (saved === 'light' || saved === 'dark') {
      document.documentElement.setAttribute('data-theme', saved);
    }
  } catch (e) { /* storage unavailable: follow the OS setting */ }
})();

// Opening index.html straight from disk cannot work (browsers only load
// JavaScript modules over HTTP), so say so instead of showing a blank page.
if (location.protocol === 'file:') {
  document.addEventListener('DOMContentLoaded', function () {
    var main = document.getElementById('main');
    if (main) {
      main.innerHTML = '<div class="page"><h1>Start a local server first</h1>'
        + '<p class="lede">This site has to be served over HTTP. In the project folder run <code>npm start</code> '
        + 'and open <code>http://localhost:8080</code>, or see the README for other ways to serve it.</p></div>';
    }
  });
}
