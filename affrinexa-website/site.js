'use strict';

const menuBtn = document.getElementById('menuBtn');
const navLinks = document.getElementById('navLinks');
const portalShell = document.getElementById('portalShell');
const portalOpen = document.getElementById('portalOpen');

menuBtn.addEventListener('click', () => navLinks.classList.toggle('open'));
navLinks.querySelectorAll('a').forEach(link => link.addEventListener('click', () => navLinks.classList.remove('open')));
document.getElementById('year').textContent = new Date().getFullYear();

const observer = new IntersectionObserver(entries => entries.forEach(entry => {
  if (entry.isIntersecting) {
    entry.target.classList.add('visible');
    observer.unobserve(entry.target);
  }
}), { threshold: 0.12 });
document.querySelectorAll('.reveal').forEach(element => observer.observe(element));

portalOpen.addEventListener('click', () => {
  portalShell.hidden = false;
  document.body.style.overflow = 'hidden';
});

function closePortal() {
  portalShell.hidden = true;
  document.body.style.overflow = '';
  portalOpen.focus();
}

document.getElementById('portalClose').addEventListener('click', closePortal);
portalShell.addEventListener('click', event => {
  if (event.target === portalShell) closePortal();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !portalShell.hidden) closePortal();
});

document.getElementById('contactForm').addEventListener('submit', event => {
  event.preventDefault();
  const formData = new FormData(event.target);
  const subject = encodeURIComponent(`Affrinexa project enquiry - ${formData.get('service')}`);
  const body = encodeURIComponent(`Name: ${formData.get('name')}\nEmail: ${formData.get('email')}\nService: ${formData.get('service')}\n\nProject details:\n${formData.get('message')}`);
  document.getElementById('formMessage').style.display = 'block';
  window.location.href = `mailto:dubiandeveloper@gmail.com?subject=${subject}&body=${body}`;
});