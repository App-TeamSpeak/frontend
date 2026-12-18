import { Link, useLocation } from 'react-router-dom';
export function Footer() {
  const { pathname } = useLocation();
  const authPilot = pathname === '/login' || pathname === '/registro';
  const dashboard = pathname === '/dashboard';
  const sprint6Footer = authPilot || dashboard || ['/perfil', '/ayuda', '/accesibilidad'].includes(pathname);
  return <footer className="site-footer border-t border-border text-sm text-muted">
    {sprint6Footer && <div className="s6-footer-desktop">
      <div className="s6-footer-main">
        <div className="s6-footer-brand">
          <span className="s6-footer-logo" aria-hidden="true">
            <img className="s6-footer-logo-bg" src="/assets/figma/sprint6-auth/footer-brand-bg.svg" alt="" />
            <img className="s6-footer-logo-icon" src="/assets/figma/sprint6-auth/footer-brand-icon.svg" alt="" />
          </span>
          <div><p>TeamSpeak</p><p>Videollamadas para estudiar en equipo.</p></div>
        </div>
        <nav className="s6-footer-links" aria-label="Enlaces de apoyo">
          <Link to="/ayuda"><img src="/assets/figma/sprint6-auth/footer-help.svg" alt="" />Ayuda</Link>
          <Link to="/accesibilidad"><img src="/assets/figma/sprint6-auth/footer-accessibility.svg" alt="" />Accesibilidad</Link>
        </nav>
      </div>
      <p className="s6-footer-copyright">© 2026 TeamSpeak</p>
    </div>}
    {!sprint6Footer && <div className="mx-auto flex max-w-[1296px] flex-wrap justify-between gap-6 px-6 py-5">
      <p>TeamSpeak · Estudia mejor, en compañía.</p>
      <nav className="flex flex-wrap gap-6" aria-label="Enlaces de apoyo">
        <Link className="inline-flex min-h-[44px] items-center" to="/accesibilidad">Accesibilidad</Link>
        <Link className="inline-flex min-h-[44px] items-center" to="/ayuda">Ayuda</Link>
      </nav>
    </div>}
  </footer>;
}
