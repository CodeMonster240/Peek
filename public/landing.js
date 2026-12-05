const revealItems = document.querySelectorAll(
  '.feature-grid article, .showcase img, .example-grid article, .list-card, .video-section img'
);

if ('IntersectionObserver' in window && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
  const revealObserver = new IntersectionObserver((entries, observer) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add('is-visible');
      observer.unobserve(entry.target);
    }
  }, { threshold: 0.12 });

  for (const item of revealItems) {
    item.classList.add('will-reveal');
    revealObserver.observe(item);
  }
}
