import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  formatGen,
  formatTokenCount,
  stripPythonWhitespace,
  type Joke,
} from '../lib/genlayer'

/**
 * Token selector as a button + modal (not a type-to-filter dropdown).
 *
 * The old combobox opened an input that looked like a search field and
 * dropped a list over the price/balance below — for a 2-token board it
 * read as editing, not picking. Now the trigger is a plain button
 * showing the selected token ("$SYMBOL — Name"); tapping it opens a
 * centred modal with the launched tokens as clickable rows (symbol,
 * name, price, supply). The filter input lives INSIDE the modal, for
 * when the board holds dozens of tokens — it is a filter, not the
 * selector itself. Click a row → selected → closed. Escape, backdrop
 * click, or Cancel closes without changing the selection.
 */
export default function TokenCombobox({
  tokens,
  selectedId,
  onSelect,
  disabled,
  placeholder,
}: {
  tokens: Joke[]
  selectedId: number | null
  onSelect: (j: Joke) => void
  disabled?: boolean
  placeholder?: string
}) {
  const selected = tokens.find((t) => t.id === selectedId) ?? null
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)

  const filtered = useMemo(() => {
    const q = stripPythonWhitespace(query).toLowerCase()
    if (!q) return tokens
    return tokens.filter(
      (t) =>
        t.symbol.toLowerCase().includes(q) ||
        t.name.toLowerCase().includes(q) ||
        `${t.symbol} ${t.name}`.toLowerCase().includes(q),
    )
  }, [query, tokens])

  useEffect(() => {
    setActive(0)
  }, [filtered.length, query])

  // Escape closes the modal without changing the selection.
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open ])

  const close = () => {
    setOpen(false)
    setQuery('')
  }

  const choose = (j: Joke) => {
    close()
    onSelect(j)
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((a) => Math.min(a + 1, filtered.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((a) => Math.max(a - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (filtered[active]) choose(filtered[active])
    }
  }

  return (
    <div className="combobox">
      <button
        type="button"
        className="combobox-trigger"
        onClick={() => setOpen(true)}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <span>
          {selected
            ? `$${selected.symbol} — ${selected.name}`
            : (placeholder ?? `Choose a launched token…`)}
        </span>
        <span aria-hidden="true">▾</span>
      </button>
      {open &&
        createPortal(
          <div className="modal-backdrop" onClick={close}>
            <div
              className="modal"
              role="dialog"
              aria-modal="true"
              aria-label="Choose a token"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 className="modal-title">Choose a token</h3>
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder={`Filter ${tokens.length} launched token${tokens.length === 1 ? '' : 's'}…`}
                aria-label="Filter tokens by name or symbol"
                autoComplete="off"
                spellCheck={false}
                autoFocus
              />
              <ul
                id="token-combobox-list"
                role="listbox"
                className="combobox-list"
                aria-activedescendant={
                  filtered[active] ? `token-option-${filtered[active].id}` : undefined
                }
              >
                {filtered.length === 0 ? (
                  <li className="combobox-empty" role="option" aria-selected="false">
                    No launched token matches “{stripPythonWhitespace(query)}”.
                  </li>
                ) : (
                  filtered.map((t, i) => (
                    <li
                      key={t.id}
                      id={`token-option-${t.id}`}
                      role="option"
                      aria-selected={t.id === selectedId}
                      className={`combobox-row ${i === active ? 'combobox-row--active' : ''} ${t.id === selectedId ? 'combobox-row--selected' : ''}`}
                      onClick={() => choose(t)}
                      onMouseEnter={() => setActive(i)}
                    >
                      <span className="combobox-token">
                        <strong>${t.symbol}</strong>
                        <span className="combobox-name">{t.name}</span>
                      </span>
                      <span className="combobox-stats">
                        <span>{formatGen(t.price)} GEN</span>
                        <span className="muted">
                          {formatTokenCount(t.supply)} supply
                        </span>
                      </span>
                    </li>
                  ))
                )}
              </ul>
              <p className="muted small combobox-count">
                {tokens.length} launched token{tokens.length === 1 ? '' : 's'}
                {stripPythonWhitespace(query) && filtered.length !== tokens.length
                  ? ` · ${filtered.length} match${filtered.length === 1 ? '' : 'es'}`
                  : ''}
                {' — '}click a token to pick it.
              </p>
              <button className="btn btn-ghost btn-sm" onClick={close}>
                Cancel
              </button>
            </div>
          </div>,
          document.body,
        )}
    </div>
  )
}
