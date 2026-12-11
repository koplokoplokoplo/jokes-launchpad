import { useEffect, useMemo, useRef, useState } from 'react'
import {
  formatGen,
  formatTokenCount,
  type Joke,
} from '../lib/genlayer'

/**
 * Searchable token selector (combobox).
 *
 * The board will hold dozens of launched tokens — a plain <select>
 * forces scrolling through all of them. This input filters live by
 * name/symbol as you type (2–3 characters is usually enough), shows
 * at most ~8 rows with its own scroll, and is keyboard navigable
 * (ArrowDown/ArrowUp + Enter, Escape to close). Each row shows the
 * name, symbol, live price, and supply so the token can be picked
 * without guessing. Launched tokens only, newest first; search — not
 * ordering — is how you find a token.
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
  const [query, setQuery] = useState(
    selected ? `$${selected.symbol} — ${selected.name}` : '',
  )
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)

  // Keep the input label in sync when the selection changes elsewhere
  // (e.g. restored from localStorage, or picked on the board).
  useEffect(() => {
    setQuery(selected ? `$${selected.symbol} — ${selected.name}` : '')
  }, [selectedId]) // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return tokens
    // A query that exactly matches the current selection's label means
    // the user hasn't typed a search yet — show the full list.
    if (
      selected &&
      q === `$${selected.symbol} — ${selected.name}`.toLowerCase()
    )
      return tokens
    return tokens.filter(
      (t) =>
        t.symbol.toLowerCase().includes(q) ||
        t.name.toLowerCase().includes(q) ||
        `${t.symbol} ${t.name}`.toLowerCase().includes(q),
    )
  }, [query, tokens, selected])

  useEffect(() => {
    setActive(0)
  }, [filtered.length, query])

  const choose = (j: Joke) => {
    setQuery(`$${j.symbol} — ${j.name}`)
    setOpen(false)
    inputRef.current?.blur()
    onSelect(j)
  }

  // Back to the selected token's label. A search that matched nothing
  // (or was abandoned with Escape/blur) must not linger in the field
  // pretending to be a filter — the selection never changed.
  const revertQuery = () => {
    setQuery(selected ? `$${selected.symbol} — ${selected.name}` : '')
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (!open) {
        setOpen(true)
        return
      }
      setActive((a) => Math.min(a + 1, filtered.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((a) => Math.max(a - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (open && filtered[active]) choose(filtered[active])
    } else if (e.key === 'Escape') {
      setOpen(false)
      revertQuery()
      inputRef.current?.blur()
    }
  }

  return (
    <div className="combobox" onBlur={(e) => {
      // Close when focus leaves the whole combobox (input or list),
      // and drop an unpicked search at the same time. A row pick runs
      // on mousedown before this blur fires, so choose() has already
      // set the label and the revert below is a no-op in that case.
      if (!e.currentTarget.contains(e.relatedTarget as Node)) {
        setOpen(false)
        revertQuery()
      }
    }}>
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-controls="token-combobox-list"
        aria-activedescendant={
          open && filtered[active] ? `token-option-${filtered[active].id}` : undefined
        }
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setOpen(true)
        }}
        onFocus={() => {
          setOpen(true)
          inputRef.current?.select()
        }}
        onKeyDown={onKeyDown}
        placeholder={placeholder ?? `Search ${tokens.length} launched token${tokens.length === 1 ? '' : 's'}…`}
        disabled={disabled}
        autoComplete="off"
        spellCheck={false}
      />
      {open && (
        <ul
          id="token-combobox-list"
          ref={listRef}
          role="listbox"
          className="combobox-list"
        >
          {filtered.length === 0 ? (
            <li className="combobox-empty" role="option" aria-selected="false">
              No launched token matches “{query.trim()}”.
            </li>
          ) : (
            filtered.map((t, i) => (
              <li
                key={t.id}
                id={`token-option-${t.id}`}
                role="option"
                aria-selected={t.id === selectedId}
                className={`combobox-row ${i === active ? 'combobox-row--active' : ''} ${t.id === selectedId ? 'combobox-row--selected' : ''}`}
                onMouseDown={(e) => {
                  // mousedown fires before blur closes the list
                  e.preventDefault()
                  choose(t)
                }}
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
      )}
      <p className="muted small combobox-count">
        {tokens.length} launched token{tokens.length === 1 ? '' : 's'}
        {query.trim() && filtered.length !== tokens.length
          ? ` · ${filtered.length} match${filtered.length === 1 ? '' : 'es'}`
          : ''}
        {' — '}type to filter, ↑↓ to move, Enter to pick.
      </p>
    </div>
  )
}
