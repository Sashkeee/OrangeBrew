export default function HopScheduleFeedback({ planned, errors }) {
    return (
        <div role="status" style={{ color: 'var(--primary-color, #ff9800)' }}>
            {errors.length > 0 ? (
                <ul>
                    {errors.map((error, index) => <li key={index}>{error}</li>)}
                </ul>
            ) : planned.size === 0 ? (
                <p>Добавьте хмель в список ингредиентов, чтобы запланировать внесение.</p>
            ) : null}
        </div>
    );
}
