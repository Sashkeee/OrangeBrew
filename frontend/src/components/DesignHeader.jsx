import { NavLink, useMatch, useNavigate } from 'react-router-dom';
import { Beer, BookOpen, Calculator, LogOut, Settings } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { brandLogo, useAppearance } from '../contexts/appearance';

const links = [
    { to: '/brewing', label: 'Пивоварение', icon: Beer },
    { to: '/brewing/library', label: 'Библиотека', icon: BookOpen, end: true },
    { to: '/calculators', label: 'Калькуляторы', icon: Calculator },
];

export function DesignHeader() {
    const { isAuthenticated, user, logout } = useAuth();
    const navigate = useNavigate();
    const inLibrary = useMatch('/brewing/library');
    const { modern } = useAppearance();

    if (!modern && !isAuthenticated) return null;

    function handleLogout() {
        logout();
        navigate('/login', { replace: true });
    }

    const brand = (
        <>
            <img src={brandLogo} alt="" width={52} height={52} />
            <span>Orange<span>Brew</span></span>
        </>
    );

    return (
        <header className="ob-design-header">
            <div className="ob-design-header__inner">
                {modern && (isAuthenticated
                    ? <NavLink to="/" end className="ob-brand" aria-label="OrangeBrew — главная">{brand}</NavLink>
                    : <div className="ob-brand">{brand}</div>)}
                {modern && isAuthenticated && (
                    <nav className="ob-navigation" aria-label="Основная навигация">
                        {links.map(({ to, label, icon, end }) => {
                            const Icon = icon;
                            return (
                                <NavLink key={to} to={to} end={end || (to === '/brewing' && Boolean(inLibrary))}>
                                    <Icon size={17} aria-hidden="true" />
                                    {label}
                                </NavLink>
                            );
                        })}
                    </nav>
                )}
                {isAuthenticated && (
                    <div className="ob-account">
                        <span className="ob-account__name" data-testid="header-username" title={user.username}>
                            {user.username}
                        </span>
                        <NavLink to="/settings" data-testid="header-settings" aria-label="Настройки" title="Настройки">
                            <Settings size={20} aria-hidden="true" />
                        </NavLink>
                        <button type="button" onClick={handleLogout} data-testid="header-logout" aria-label="Выйти" title="Выйти">
                            <LogOut size={20} aria-hidden="true" />
                        </button>
                    </div>
                )}
            </div>
        </header>
    );
}
