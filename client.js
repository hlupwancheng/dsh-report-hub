window.__ModuleLoader__.load({
  id: 'dsh-report-hub',

  factory(require) {
    const React = require('react');
    const h = React.createElement;

    const NAMESPACE = 'dsh-report-hub';
    const PANEL_ID = 'report-hub';

    const zh = {
      'nav.label': '日报周报',
      'nav.title': '日报周报工作台',
      'frame.title': '日报周报工作台',
      'open.external': '在浏览器打开',
    };
    const en = {
      'nav.label': 'Reports',
      'nav.title': 'Daily & weekly reports',
      'frame.title': 'Daily and weekly report workbench',
      'open.external': 'Open in browser',
    };

    const STYLES = `
      .dsh-rh-host {
        width: 100%;
        height: 100%;
        min-height: 0;
        display: flex;
        flex-direction: column;
        background: #f2ede3;
      }
      .dsh-rh-bar {
        flex: none;
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 12px;
        padding: 8px 14px;
        background: linear-gradient(180deg, #f7f2e9 0%, #f0e9dc 100%);
        border-bottom: 1px solid #dfd5c3;
        color: #586a61;
        font-size: 12px;
      }
      .dsh-rh-open {
        appearance: none;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        border: 1px solid rgba(255,255,255,.16);
        background: linear-gradient(135deg, #1c5a46 0%, #2f755d 100%);
        color: #fff8ea;
        border-radius: 999px;
        padding: 7px 14px 7px 12px;
        cursor: pointer;
        font-size: 12px;
        font-weight: 600;
        line-height: 1.2;
        letter-spacing: .01em;
        box-shadow: 0 3px 10px rgba(28,90,70,.22), inset 0 1px 0 rgba(255,255,255,.12);
        transition: transform .16s ease, box-shadow .16s ease, filter .16s ease;
      }
      .dsh-rh-open:hover { transform: translateY(-1px); filter: brightness(1.06); box-shadow: 0 5px 14px rgba(28,90,70,.3), inset 0 1px 0 rgba(255,255,255,.14); }
      .dsh-rh-open:active { transform: translateY(0); box-shadow: 0 2px 6px rgba(28,90,70,.22); }
      .dsh-rh-open:focus-visible { outline: 2px solid #df6638; outline-offset: 2px; }
      .dsh-rh-open svg { width: 14px; height: 14px; flex: none; }
      .dsh-rh-frame {
        flex: 1 1 auto;
        width: 100%;
        height: 100%;
        min-height: 0;
        border: 0;
        display: block;
        background: #f2ede3;
      }
    `;

    function workbenchUrl() {
      // Keep this on the PAGE's origin. DSH Desktop serves the client from
      // dsh-app://app/ and forwards non-static paths from that scheme to the
      // local host; its HTTP origin rejects cross-site frames. Never hard-code
      // a DSH port: it changes per run.
      try {
        return new URL('/report-hub/', document.baseURI || window.location.href).href;
      } catch {}
      return '/report-hub/';
    }

    function externalWorkbenchUrl() {
      // The "Open in browser" action needs an http(s) URL, which the desktop
      // shell publishes on its transport; ordinary web shells use the page's
      // own http(s) base.
      const transport = window.__DSH_TRANSPORT__;
      const candidates = [transport && transport.streamBaseUrl, document.baseURI, window.location.href];
      for (const candidate of candidates) {
        if (!candidate) continue;
        try {
          const url = new URL('/report-hub/', candidate);
          if (url.protocol === 'http:' || url.protocol === 'https:') return url.href;
        } catch {}
      }
      return workbenchUrl();
    }

    const ICON_DATA_URI = 'data:image/png;base64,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';

    function ReportIcon({ size = 18 }) {
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 180 180', fill: 'none', 'aria-hidden': 'true' },
        h('image', { width: 180, height: 180, href: ICON_DATA_URI }),
      );
    }

    function ReportHubPanel(_props, ctx) {
      const t = ctx.locale.bind(NAMESPACE);
      const url = workbenchUrl();
      return h(
        'div',
        { className: 'dsh-rh-host' },
        h('style', null, STYLES),
        h(
          'div',
          { className: 'dsh-rh-bar' },
          h('button', {
            type: 'button',
            className: 'dsh-rh-open',
            title: t('open.external'),
            onClick: () => window.open(externalWorkbenchUrl(), '_blank', 'noopener,noreferrer'),
          },
          h('svg', {
            viewBox: '0 0 24 24',
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.9,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            'aria-hidden': 'true',
          }, h('path', { d: 'M14 4h6v6M20 4l-9 9M10 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-4' })),
          h('span', null, t('open.external'))),
        ),
        h('iframe', {
          className: 'dsh-rh-frame',
          src: url,
          title: t('frame.title'),
          allow: 'clipboard-write',
        }),
      );
    }

    return {
      inject: ['slots', 'locale'],

      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NAMESPACE, 'zh', zh));
        ctx.effect(() => ctx.locale.register(NAMESPACE, 'en', en));
        const translate = ctx.locale.bind(NAMESPACE);

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 28,
          label: () => translate('nav.label'),
          locale: NAMESPACE,
        }, ReportIcon));

        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NAMESPACE,
        }, (props) => ReportHubPanel(props, ctx)));
      },
    };
  },
});
