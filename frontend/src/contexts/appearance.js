import { createContext, useContext } from 'react';

export const backgroundOptions = [
    { id: 'copper', name: 'Медный цех', image: '/appearance/copper.webp' },
    { id: 'steel', name: 'Ряд ЦКТ', image: '/appearance/steel.webp' },
    { id: 'valves', name: 'Краны и трубы', image: '/appearance/valves.webp' },
    { id: 'none', name: 'Без фото' },
];

export const brandLogo = '/appearance/logo-copper-core.svg';

export const AppearanceContext = createContext(null);

export function useAppearance() {
    const appearance = useContext(AppearanceContext);
    if (!appearance) throw new Error('useAppearance must be used within AppearanceProvider');
    return appearance;
}
