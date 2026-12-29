const installed = new URLSearchParams(location.search);
document.getElementById('version').textContent = installed.get('version');
document.getElementById('folder').textContent = installed.get('folder');
const finish = document.getElementById('finish');
finish.addEventListener('click', () => window.close());
window.addEventListener('focus', () => finish.focus(), { once: true });
finish.focus();
