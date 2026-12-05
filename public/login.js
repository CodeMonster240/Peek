for (const button of document.querySelectorAll('.demo-account')) {
  button.addEventListener('click', () => {
    try {
      localStorage.setItem('peek-display-name', button.dataset.name);
      window.location.assign('/app');
    } catch {
      document.getElementById('loginError').textContent =
        'Your browser could not save this demo identity. Check your storage settings and try again.';
    }
  });
}
