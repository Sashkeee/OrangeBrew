import { useLayoutEffect, useState } from 'react';
import { AppearanceContext, backgroundOptions } from './appearance';

const DESIGN_KEY = 'orangebrew_design';
const BACKGROUND_KEY = 'orangebrew_background';

function readPreference(key) {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

function savePreference(key, value) {
    try {
        localStorage.setItem(key, value);
    } catch {
        // Appearance still works for this session if storage is unavailable.
    }
}

export function AppearanceProvider({ children }) {
    const [modern, setModern] = useState(() => readPreference(DESIGN_KEY) !== 'classic');
    const [background, setBackground] = useState(() => {
        const saved = readPreference(BACKGROUND_KEY);
        return backgroundOptions.find(option => option.id === saved) ?? backgroundOptions[0];
    });

    useLayoutEffect(() => {
        const root = document.documentElement;
        if (modern) root.dataset.obDesign = 'modern';
        if (modern && background.image) {
            root.dataset.obPhoto = background.id;
            root.style.setProperty('--ob-photo', `url("${background.image}")`);
        }
        return () => {
            delete root.dataset.obDesign;
            delete root.dataset.obPhoto;
            root.style.removeProperty('--ob-photo');
        };
    }, [modern, background]);

    function toggleDesign() {
        const next = !modern;
        setModern(next);
        savePreference(DESIGN_KEY, next ? 'modern' : 'classic');
    }

    function chooseBackground(option) {
        setBackground(option);
        savePreference(BACKGROUND_KEY, option.id);
    }

    return (
        <AppearanceContext.Provider value={{ modern, background, toggleDesign, chooseBackground }}>
            {children}
        </AppearanceContext.Provider>
    );
}
