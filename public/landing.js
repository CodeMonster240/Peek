const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

/* Reveal the list items as they come up the page */

const revealItems = document.querySelectorAll('.todo-body, .todo-head, .landing-footer > *');

if ('IntersectionObserver' in window && !reduceMotion.matches) {
  const pending = new Set();

  for (const element of revealItems) {
    element.classList.add('reveal');
    pending.add(element);
  }

  const show = (element) => {
    if (!pending.delete(element)) return;
    element.classList.add('is-visible');
  };

  const revealObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      show(entry.target);
      revealObserver.unobserve(entry.target);
    }
  }, { threshold: 0.01, rootMargin: '0px 0px -2% 0px' });

  for (const item of revealItems) revealObserver.observe(item);

  let frame = 0;
  const sweep = () => {
    frame = 0;
    if (!pending.size) return;
    const limit = window.innerHeight * 0.97;

    for (const element of Array.from(pending)) {
      const rect = element.getBoundingClientRect();
      if (rect.top < limit || rect.bottom < 0) show(element);
    }
  };
  const queueSweep = () => {
    if (frame) return;
    frame = requestAnimationFrame(sweep);
  };

  window.addEventListener('scroll', queueSweep, { passive: true });
  window.addEventListener('resize', queueSweep, { passive: true });
}

/* Scroll-linked behaviour */

const canAnimate = !reduceMotion.matches && window.gsap && window.ScrollTrigger;

if (canAnimate) {
  const gsap = window.gsap;
  const ScrollTrigger = window.ScrollTrigger;

  gsap.registerPlugin(ScrollTrigger);

  if (window.Lenis) {
    const lenis = new window.Lenis({ duration: 1.1, smoothWheel: true });
    lenis.on('scroll', ScrollTrigger.update);
    gsap.ticker.add((time) => lenis.raf(time * 1000));
    gsap.ticker.lagSmoothing(0);

    for (const link of document.querySelectorAll('a[href^="#"]')) {
      link.addEventListener('click', (event) => {
        const target = document.querySelector(link.getAttribute('href'));
        if (!target) return;
        event.preventDefault();
        lenis.scrollTo(target);
      });
    }
  }

  const items = Array.from(document.querySelectorAll('.todo-item'));

  items.forEach((item, index) => {
    const check = item.querySelector('.todo-check');
    const path = item.querySelector('.todo-check path');
    if (!check || !path) return;

    gsap.set(path, { strokeDashoffset: 1 });

    const timeline = gsap.timeline({ paused: true, defaults: { ease: 'power2.out' } });
    timeline
      .to(check, { scale: 0.9, duration: 0.12, ease: 'power2.in' }, 0)
      .add(() => item.classList.add('is-done'), 0.1)
      .to(check, { scale: 1.12, duration: 0.2, ease: 'back.out(2)' }, 0.12)
      .to(check, { scale: 1, duration: 0.2 }, 0.32)
      .to(path, { strokeDashoffset: 0, duration: 0.38, ease: 'power2.inOut' }, 0.12);

    const nextCheck = items[index + 1] ? items[index + 1].querySelector('.todo-check') : null;

    ScrollTrigger.create({
      trigger: item,
      start: index === items.length - 1 ? 'top 65%' : 'bottom 55%',
      onEnter: () => {
        if (item.classList.contains('is-done')) return;
        timeline.play(0);
        if (nextCheck) gsap.to(nextCheck, { borderColor: '#1d1d1f', duration: 0.4, overwrite: 'auto' });
      },
    });
  });

  window.addEventListener('load', () => ScrollTrigger.refresh());
} else {
  for (const item of document.querySelectorAll('.todo-item')) item.classList.add('is-done');
}
