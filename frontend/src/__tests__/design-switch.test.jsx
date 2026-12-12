import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import App from '../App';

const storageKey = 'orangebrew_design';

vi.mock('../hooks/useProcess', () => ({ useProcess: () => ({ status: 'IDLE' }) }));
vi.mock('../hooks/useSensors', () => ({ useSensors: () => ({ connected: false, rawSensors: [] }) }));
vi.mock('../api/client', () => ({
    deviceApi: { getAll: async () => [] },
    settingsApi: { getAll: async () => ({}) },
}));

function openInterface() {
    fireEvent.click(screen.getByTestId('header-settings'));
    fireEvent.click(screen.getByRole('button', { name: 'Интерфейс' }));
}

beforeEach(() => {
    localStorage.clear();
    const payload = btoa(JSON.stringify({ id: 1, username: 'brew-user', role: 'user' }));
    localStorage.setItem('orangebrew_token', ['test', payload, 'test'].join('.'));
    window.history.replaceState({}, '', '/');
});

afterEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/');
});

it('keeps unsaved interface settings and focus when switching designs', () => {
    render(<App />);
    openInterface();
    const graphPoints = screen.getByRole('spinbutton');
    const toggle = screen.getByRole('button', { name: 'Новый дизайн' });

    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(document.documentElement).toHaveAttribute('data-ob-design', 'modern');
    expect(document.documentElement).toHaveAttribute('data-ob-photo', 'copper');
    fireEvent.change(graphPoints, { target: { value: '75' } });
    toggle.focus();

    fireEvent.click(toggle);
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(document.documentElement).not.toHaveAttribute('data-ob-design');
    expect(localStorage.getItem(storageKey)).toBe('classic');
    expect(screen.getByRole('spinbutton')).toBe(graphPoints);

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(document.documentElement).toHaveAttribute('data-ob-design', 'modern');
    expect(localStorage.getItem(storageKey)).toBe('modern');
    expect(graphPoints).toHaveValue(75);
    expect(window.location.pathname).toBe('/settings');
});

it.each(['modern', 'classic'])('restores saved %s design when the app opens again', design => {
    localStorage.setItem(storageKey, design);
    render(<App />);
    expect(screen.getByTestId('header-username')).toHaveTextContent('brew-user');
    expect(screen.getByTestId('header-settings')).toBe(screen.getByRole('link', { name: 'Настройки' }));
    expect(screen.getByTestId('header-logout')).toBe(screen.getByRole('button', { name: 'Выйти' }));
    expect(screen.queryByRole('button', { name: 'Новый дизайн' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Оформление' })).not.toBeInTheDocument();
    openInterface();

    expect(screen.getByRole('button', { name: 'Новый дизайн', pressed: design === 'modern' })).toBeInTheDocument();
    if (design === 'modern') {
        expect(document.documentElement).toHaveAttribute('data-ob-design', 'modern');
        expect(document.documentElement).toHaveAttribute('data-ob-photo', 'copper');
    } else {
        expect(document.documentElement).not.toHaveAttribute('data-ob-design');
        expect(document.documentElement).not.toHaveAttribute('data-ob-photo');
    }

    fireEvent.click(screen.getByTestId('header-logout'));
    expect(window.location.pathname).toBe('/login');
    expect(localStorage.getItem('orangebrew_token')).toBeNull();
    for (const id of ['header-username', 'header-settings', 'header-logout']) {
        expect(screen.queryByTestId(id)).not.toBeInTheDocument();
    }
});

it('remembers the photo and keeps the selected brand mark even with an old logo preference', () => {
    localStorage.setItem(storageKey, 'modern');
    localStorage.setItem('orangebrew_logo_mark', 'copper-forged');
    const firstSession = render(<App />);
    openInterface();
    fireEvent.click(screen.getByRole('button', { name: 'Оформление' }));

    fireEvent.click(screen.getByLabelText('Ряд ЦКТ'));
    expect(document.documentElement).toHaveAttribute('data-ob-photo', 'steel');
    expect(firstSession.container.querySelector('.ob-brand img')).toHaveAttribute('src', '/appearance/logo-copper-core.svg');

    fireEvent.click(screen.getByRole('button', { name: 'Новый дизайн' }));
    expect(document.documentElement).not.toHaveAttribute('data-ob-photo');
    expect(screen.queryByRole('button', { name: 'Оформление' })).not.toBeInTheDocument();
    firstSession.unmount();

    render(<App />);
    openInterface();
    fireEvent.click(screen.getByRole('button', { name: 'Новый дизайн' }));
    fireEvent.click(screen.getByRole('button', { name: 'Оформление' }));
    expect(document.documentElement).toHaveAttribute('data-ob-photo', 'steel');
    expect(screen.getByLabelText('Ряд ЦКТ')).toBeChecked();
    expect(screen.getByRole('link', { name: 'Скачать логотип SVG', hidden: true })).toHaveAttribute('href', '/appearance/logo-copper-core.svg');

    fireEvent.click(screen.getByLabelText('Без фото'));
    expect(document.documentElement).not.toHaveAttribute('data-ob-photo');
    expect(localStorage.getItem('orangebrew_background')).toBe('none');
});
