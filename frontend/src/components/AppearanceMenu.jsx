import { Download, Palette, X } from 'lucide-react';
import { backgroundOptions, brandLogo, useAppearance } from '../contexts/appearance';

const PANEL_ID = 'ob-appearance-panel';

function Choice({ group, option, active, onSelect, children }) {
    return (
        <label className="ob-appearance-choice">
            <input
                type="radio"
                name={group}
                value={option.id}
                checked={active}
                onChange={() => onSelect(option)}
            />
            <span className="ob-appearance-choice__preview" aria-hidden="true">{children}</span>
            <span>{option.name}</span>
        </label>
    );
}

export function AppearanceMenu() {
    const { background, chooseBackground } = useAppearance();

    return (
        <>
            <button
                className="ob-appearance-trigger"
                type="button"
                popoverTarget={PANEL_ID}
                aria-label="Оформление"
                title="Оформление"
            >
                <Palette size={18} aria-hidden="true" />
                Оформление
            </button>
            <section
                id={PANEL_ID}
                className="ob-appearance-panel"
                popover="auto"
                aria-labelledby="ob-appearance-title"
            >
                <header>
                    <h2 id="ob-appearance-title">Оформление</h2>
                    <button
                        className="ob-appearance-close"
                        type="button"
                        popoverTarget={PANEL_ID}
                        popoverTargetAction="hide"
                        aria-label="Закрыть настройки оформления"
                    >
                        <X size={18} aria-hidden="true" />
                    </button>
                </header>
                <fieldset>
                    <legend>Фон страницы</legend>
                    <div className="ob-appearance-options">
                        {backgroundOptions.map(option => (
                            <Choice
                                key={option.id}
                                group="ob-background"
                                option={option}
                                active={background.id === option.id}
                                onSelect={chooseBackground}
                            >
                                {option.image && <img src={option.image} alt="" loading="lazy" />}
                            </Choice>
                        ))}
                    </div>
                </fieldset>
                <a className="ob-appearance-download" href={brandLogo} download>
                    <Download size={16} aria-hidden="true" />
                    Скачать логотип SVG
                </a>
            </section>
        </>
    );
}
