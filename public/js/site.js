/* Choose Joy Outreach · site behaviour.
   Progressive enhancement only: every page reads and works without this file. */
(function () {
  'use strict';
  var d = document;
  var root = d.documentElement;

  /* Turnstile calls this by name when it needs the visitor to click, so the widget gets its space. */
  window.cjoTurnstileShown = function () {
    d.querySelectorAll('.form__turnstile').forEach(function (el) { el.classList.add('is-shown'); });
  };

  try {
    /* Header: clear over a photograph at the top of the page, solid once scrolled. */
    var header = d.querySelector('.site-header');
    if (header) {
      var setHeader = function () { header.classList.toggle('is-scrolled', window.scrollY > 16); };
      setHeader();
      window.addEventListener('scroll', setHeader, { passive: true });
    }

    /* Small screens: the navigation is a disclosure. The links come before the button in the
       page order, so opening the menu moves focus to the first link. It closes on Escape, on
       choosing a link, and when focus leaves the header. */
    var toggle = d.querySelector('.nav-toggle');
    var nav = d.getElementById('site-nav');
    if (header && toggle && nav) {
      var label = toggle.querySelector('.nav-toggle__text');
      var isOpen = function () { return toggle.getAttribute('aria-expanded') === 'true'; };
      var setNav = function (open, focusFirst) {
        toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (label) label.textContent = open ? 'Close' : 'Menu';
        header.classList.toggle('nav-open', open);
        root.classList.toggle('nav-locked', open);
        if (open && focusFirst) {
          var first = nav.querySelector('a');
          if (first) first.focus();
        }
      };
      toggle.addEventListener('click', function () { setNav(!isOpen(), true); });
      nav.addEventListener('click', function (e) { if (e.target.closest('a')) setNav(false); });
      d.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && isOpen()) { setNav(false); toggle.focus(); }
      });
      header.addEventListener('focusout', function (e) {
        if (isOpen() && e.relatedTarget && !header.contains(e.relatedTarget)) setNav(false);
      });
      var wide = window.matchMedia('(min-width: 60em)');
      var onWide = function (e) { if (e.matches) setNav(false); };
      if (wide.addEventListener) wide.addEventListener('change', onWide);
      else if (wide.addListener) wide.addListener(onWide);
    }

    /* Contact: a link can choose the topic, for example contact.html?topic=volunteer#message. */
    var topic = d.getElementById('c-topic');
    if (topic && window.URLSearchParams) {
      var wanted = (new URLSearchParams(window.location.search).get('topic') || '').replace(/[^a-z-]/g, '');
      var choice = wanted && topic.querySelector('option[data-topic="' + wanted + '"]');
      if (choice) choice.selected = true;
    }

    /* Forms: in a review draft or a pull-request preview nothing is sent anywhere, and the page says so. */
    if (root.getAttribute('data-forms') === 'preview') {
      d.querySelectorAll('form[data-form]').forEach(function (form) {
        form.addEventListener('submit', function (e) {
          e.preventDefault();
          var status = form.querySelector('.form__status');
          if (!status) return;
          status.hidden = false;
          status.textContent = 'Thank you. This is a preview of the website, so nothing was sent. On the live site, this form reaches our team.';
          status.focus();
        });
      });
    }

    /* Forms on the live site: send without leaving the page and say what happened right there.
       Without this script the form still posts normally and the handler answers with a page. */
    if (root.getAttribute('data-forms') === 'live' && window.fetch && window.FormData) {
      var tryAgain = 'Sorry, your message didn\u2019t send. Please check your connection and try again in a\u00a0moment.';
      d.querySelectorAll('form[data-form]').forEach(function (form) {
        var status = form.querySelector('.form__status');
        var button = form.querySelector('button[type="submit"]');
        if (!status) return;
        var say = function (text, isError) {
          status.hidden = false;
          status.textContent = text;
          status.classList.toggle('is-error', !!isError);
          status.focus();
        };
        form.addEventListener('submit', function (e) {
          e.preventDefault();
          if (form.getAttribute('aria-busy') === 'true') return;
          form.setAttribute('aria-busy', 'true');
          if (button) button.disabled = true;
          fetch(form.action, { method: 'POST', body: new FormData(form), headers: { Accept: 'application/json' }, credentials: 'same-origin' })
            .then(function (res) { return res.json().catch(function () { return {}; }); })
            .then(function (data) {
              if (data && data.ok) {
                form.reset();
                say(form.getAttribute('data-sent') || 'Thank you. Your message has reached our\u00a0team.', false);
              } else {
                say((data && data.message) || tryAgain, true);
              }
            }, function () { say(tryAgain, true); })
            .then(function () {
              form.removeAttribute('aria-busy');
              if (button) button.disabled = false;
              /* A spam-check token works once, so get a fresh one for the next send. */
              var widget = form.querySelector('.cf-turnstile');
              if (widget && window.turnstile) {
                widget.classList.remove('is-shown');
                try { window.turnstile.reset(widget); } catch (x) { /* the widget reloads itself */ }
              }
            });
        });
      });
    }

    /* Printing opens every answer so the whole page is on paper. */
    window.addEventListener('beforeprint', function () {
      d.querySelectorAll('details').forEach(function (x) { x.open = true; });
    });
  } catch (err) {
    /* Fall back to the plain page rather than leave anything half-enhanced. */
    root.classList.remove('js');
    if (window.console && console.error) console.error(err);
  }
})();
