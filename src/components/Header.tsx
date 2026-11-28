'use client';

import React from 'react';
import { Calendar } from 'primereact/calendar';
import { Menu } from 'primereact/menu';

interface HeaderProps {
  selectedMonthDate: Date;
  onMonthChange: (newDate: Date) => void;
  onOpenNewTransaction: () => void;
  onOpenCards: () => void;
  onOpenCategories: () => void;
  onOpenTelegram: () => void;
  onSignOut: () => void;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  signingOut: boolean;
  userEmail: string | null;
}

export default function Header({
  selectedMonthDate,
  onMonthChange,
  onOpenNewTransaction,
  onOpenCards,
  onOpenCategories,
  onOpenTelegram,
  onSignOut,
  darkMode,
  onToggleDarkMode,
  signingOut,
  userEmail
}: HeaderProps) {
  const menuRef = React.useRef<Menu>(null);
  const [menuOpen, setMenuOpen] = React.useState(false);
  const now = new Date();
  const isCurrentMonth = now.getFullYear() === selectedMonthDate.getFullYear()
    && now.getMonth() === selectedMonthDate.getMonth();
  const options = [
    {
      label: userEmail ?? 'Minha conta',
      items: [
        { label: 'Meus cartões', icon: 'pi pi-credit-card', command: onOpenCards },
        { label: 'Categorias', icon: 'pi pi-tags', command: onOpenCategories },
        { label: 'Telegram', icon: 'pi pi-send', command: onOpenTelegram },
        { label: darkMode ? 'Tema claro' : 'Tema escuro', icon: darkMode ? 'pi pi-sun' : 'pi pi-moon', command: onToggleDarkMode },
        { label: 'Sair', icon: 'pi pi-sign-out', command: onSignOut, disabled: signingOut }
      ]
    }
  ];

  function moveMonth(offset: number) {
    onMonthChange(new Date(selectedMonthDate.getFullYear(), selectedMonthDate.getMonth() + offset, 1, 12));
  }

  return (
    <header>
      <div className="app-topbar">
        <div className="app-width app-topbar-content">
          <span className="app-brand">
            <span className="app-brand-icon"><i className="pi pi-wallet" aria-hidden="true" /></span>
            Economizaê
          </span>
          <div className="app-topbar-actions">
            <button type="button" className="app-button app-button-primary" aria-label="Novo lançamento" onClick={onOpenNewTransaction}>
              <i className="pi pi-plus" aria-hidden="true" />
              <span className="new-entry-label">Novo lançamento</span>
              <span className="new-entry-short" aria-hidden="true">Novo</span>
            </button>
            <button type="button" className="app-icon-button app-menu-trigger" aria-label="Menu da conta"
              aria-haspopup="menu" aria-expanded={menuOpen} aria-controls="account-menu"
              onClick={(event) => menuRef.current?.toggle(event)}>
              <i className="pi pi-bars" aria-hidden="true" />
            </button>
            <Menu id="account-menu" ref={menuRef} model={options} popup popupAlignment="right"
              className="app-account-menu" onShow={() => setMenuOpen(true)} onHide={() => setMenuOpen(false)} />
          </div>
        </div>
      </div>

      <div className="app-width app-page-heading">
        <h1>Visão do mês</h1>
        <div className="month-controls">
          <div className="month-picker">
            <button type="button" className="app-icon-button" aria-label="Mês anterior" onClick={() => moveMonth(-1)}>
              <i className="pi pi-chevron-left" aria-hidden="true" />
            </button>
            <Calendar
              value={selectedMonthDate}
              onChange={({ value }) => {
                if (value instanceof Date) onMonthChange(new Date(value.getFullYear(), value.getMonth(), 1, 12));
              }}
              ariaLabelledBy="selected-month-label"
              view="month"
              dateFormat="MM yy"
              locale="pt-BR"
              readOnlyInput
              showOnFocus={false}
              showIcon
              className="app-month-calendar"
            />
            <span id="selected-month-label" className="sr-only">Mês selecionado</span>
            <button type="button" className="app-icon-button" aria-label="Próximo mês" onClick={() => moveMonth(1)}>
              <i className="pi pi-chevron-right" aria-hidden="true" />
            </button>
          </div>
          {!isCurrentMonth && (
            <button type="button" className="app-button app-button-text"
              onClick={() => onMonthChange(new Date(now.getFullYear(), now.getMonth(), 1, 12))}>
              Mês atual
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
