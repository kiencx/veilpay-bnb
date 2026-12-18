// Each page uses native links. Keep the original transfer lab and its CSS isolated.
const path = location.pathname.replace(/\/+$/, '') || '/'
if (path === '/playground') {
  document.title = 'Privacy playground · VeilPay'
  void import('./main')
} else {
  void import('./site').then(({ renderSite }) => renderSite(path))
}
