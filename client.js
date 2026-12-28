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
        justify-content: space-between;
        gap: 12px;
        padding: 8px 14px;
        background: #f2ede3;
        border-bottom: 1px solid #dfd5c3;
        color: #586a61;
        font-size: 12px;
      }
      .dsh-rh-barTitle { font-weight: 600; color: #21362e; }
      .dsh-rh-open {
        appearance: none;
        border: 1px solid #d6c9b5;
        background: #fffdf8;
        color: #21362e;
        border-radius: 8px;
        padding: 4px 9px;
        cursor: pointer;
        font-size: 11px;
      }
      .dsh-rh-open:hover { border-color: #9f8b73; }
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

    function workbenchOrigin() {
      try {
        if (window.location.protocol === 'http:' || window.location.protocol === 'https:') return window.location.origin;
      } catch {}
      return 'http://127.0.0.1:29997';
    }

    function ReportIcon({ size = 18 }) {
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 180 180', fill: 'none', 'aria-hidden': 'true' },
        h('rect', { width: 180, height: 180, rx: 40, fill: '#fff8f2' }),
        h('circle', { cx: 51, cy: 42, r: 15.5, fill: '#ff6a00' }),
        h('path', {
          d: 'M51 82V135M51 112C51 99 67 93 88 93C107 93 122 105 122 119V135',
          stroke: '#111111', strokeWidth: 24, strokeLinecap: 'round', strokeLinejoin: 'round',
        }),
      );
    }

    function ReportHubPanel(_props, ctx) {
      const t = ctx.locale.bind(NAMESPACE);
      const origin = workbenchOrigin();
      const url = origin + '/report-hub/';
      return h(
        'div',
        { className: 'dsh-rh-host' },
        h('style', null, STYLES),
        h(
          'div',
          { className: 'dsh-rh-bar' },
          h('span', { className: 'dsh-rh-barTitle' }, t('nav.title')),
          h('button', {
            type: 'button',
            className: 'dsh-rh-open',
            onClick: () => window.open(url, '_blank', 'noopener,noreferrer'),
          }, t('open.external')),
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
