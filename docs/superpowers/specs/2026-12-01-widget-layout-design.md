# Ovládací prvky jako widgety — design

Datum: 2026-12-01 · Stav: schváleno · Větev: `feature/language-switcher`

## Cíl

1. Sjednotit proporce a zaoblení všech ovládacích prvků.
2. Estetičtější výchozí rozmístění pro desktop i mobil.
3. Každý ovládací prvek je widget, který jde podržením přesunout po ploše; pozice se pamatuje.

Mimo rozsah: HUD (progress) a prefetch čip zůstávají pevné — jsou to stavové prvky, ne ovládání. Okna (info / About) se nemění.

## 1. Rozměrový systém (`styles.css` §1)

| Token | Hodnota | Použití |
|---|---|---|
| `--ctl-h` | `48px` | vnější výška (vodorovný widget) / šířka (svislý widget) / průměr avataru |
| `--ctl-item` | `36px` | výška tlačítka uvnitř widgetu; čtvercová tlačítka 36×36 |
| `--ctl-pad` | `5px` | vnitřní odsazení kontejneru (36 + 2×5 + 2×1 border = 48) |
| `--ctl-gap` | `4px` | mezera mezi tlačítky |
| `--ctl-font` | `11px` | mono, `letter-spacing: 1.2px`, uppercase — všechny popisky widgetů |
| `--edge` | `16px` desktop / `12px` mobil | odstup od okraje viewportu, vždy `+ env(safe-area-inset-*)` |
| `--radius-sm` | `6px` | nahrazuje natvrdo psané `6px` / `10px` v §11–13 |

- Kontejnery i tlačítka jsou pilulky (`--radius-chip`), takže soustřednost platí automaticky. Okna `--radius-win` 16 px, prvky v nich `--radius-ctl` 10 px (16 − 6).
- Avatar je `--ctl-h` všude; mobilní zmenšení na 40 px se ruší.
- Textová tlačítka (`.loc-item`, `.lang-item`) mají výšku `--ctl-item` a vodorovný padding 12 px; čtvercová (`.action-item`) 36×36.

## 2. Režim rozmístění a výchozí pozice

Režim určuje **jediný media query** sdílený CSS a JS:
`LAYOUT_MOBILE_MQ = "(max-width: 720px), (max-height: 500px)"` → `mobile`, jinak `desktop`.
Pro ukládání pozic se `mobile` dělí podle orientace na `mobile-portrait` / `mobile-landscape` (3 profily).

Pozn.: existující `MOBILE_LAYOUT_MQ` (≤720px, režim oken) zůstává beze změny — jde o jinou otázku (sheet vs. plovoucí okno).

### Desktop
```
┌────────────────────────────────────────┐
│       [SEAHORSE|RENATE|DEEP] [CZ|EN] (◉)│   loc: top-center
│                                        │   lang: top-right, vlevo od avataru (gap 8px)
│                   ·                    │   about: top-right
│                                     [+]│   zoom: bottom-right, svislý (+ − i)
│                                     [−]│
│              [━━━━━━━━━]            [i]│   HUD: bottom-center (beze změny)
└────────────────────────────────────────┘
```

### Mobil (portrait i landscape)
```
┌────────────────────┐
│[SEAHORSE|RENATE|DEEP]   loc: top-center
│                    │
│         ·          │
│(◉)              [+]│   about: bottom-left, nad lang (gap 8px)
│[CZ]             [−]│   lang: bottom-left, SVISLÝ
│[EN]  [━━━━━]    [i]│   zoom: bottom-right, svislý
└────────────────────┘   HUD: bottom-center, šířka min(260px, 40vw)
```

- `lang` je vodorovný na desktopu, svislý na mobilu (čistě CSS přes media query). Orientace se tažením nemění.
- Odpadá stávající hack `@media (max-width: 560px) #langbar { top: 70px }`.
- Výchozí pozice žijí **v CSS** — JS přidává inline geometrii jen přesunutým widgetům, takže při načtení nic neproblikne.

## 3. Widgety a gesto přesunu (`web/widgets.js`, nový)

Samostatný soubor ve stylu `i18n.js`: IIFE, vystavuje `window.PF_WIDGETS = { reset, hasCustomLayout }`. Načítá se `defer` **před** `app.js`. Na `app.js` nezávisí.

### Markup
Kořenové elementy widgetů (`#location-menu`, `#lang-menu`, `#btn-about`, `#action-menu`) dostanou `data-widget="loc|lang|about|zoom"`. **Wrappery `#topbar`, `#langbar`, `#aboutbar`, `#actionbar` se odstraní** — widget je sám `position: fixed` s výchozí pozicí v CSS. (Důvod: `#actionbar`/`#aboutbar` mají `transform`, a `position: fixed` uvnitř transformovaného předka se počítá vůči předkovi, ne viewportu.) Atributy `aria-label` z wrapperů přejdou na widgety. Selektory v `app.js` používají id vnitřních prvků, ne wrapperů — ověřit při implementaci.

Výchozí CSS smí centrovat přes `transform` (např. `loc`: `left: 50%; transform: translateX(-50%)`). Umístěný widget dostane inline `left/top` + `transform: none`. Tažení používá samostatné CSS vlastnosti `translate` (posun) a `scale` (zvednutí), které se s `transform` nepřou.
`#btn-in`, `#btn-out` mají `data-no-drag` (podržení = plynulý zoom, beze změny).

### Gesto (Pointer Events, shodně myš i dotyk)
1. `pointerdown` na widgetu (ne na `[data-no-drag]`, jen primární tlačítko / jeden prst) → časovač **400 ms**, zapamatuj počáteční bod.
2. Zrušení před vypršením: pohyb > **8 px**, `pointerup`, `pointercancel`, druhý dotyk (pinch). Ťuknutí tak funguje jako dnes.
3. Po 400 ms → **zvednutí**: třída `.widget-lifted` (scale 1.06, výraznější stín, `cursor: grabbing`, z-index 55), `navigator.vibrate?.(10)`, `setPointerCapture`. Widget sleduje ukazatel přes `transform: translate(...)`.
4. `pointerup` → výpočet cílové pozice (přichycení / kolize, viz níže), uložení. Následující `click` na widgetu se potlačí (jednorázový capture listener), aby puštění CZ nepřeplo jazyk ani neotevřelo About/Info.
5. `Escape` během tažení → animovaný návrat na původní místo.
6. Dokud je otevřené modální okno (mobilní sheet), gesto se nespouští — sheet widgety stejně překrývá; kontrola: `matchMedia("(max-width: 720px)").matches && document.querySelector(".win-panel.open")`.

Zabezpečení dotyku na widgetech: `touch-action: none`, `-webkit-touch-callout: none`, `user-select: none`, `contextmenu` → `preventDefault()` (jinak iOS při podržení avataru nabídne „Uložit obrázek“).

### Přichytávání
- 8 kotev: rohy + středy hran, s odsazením `--edge` + safe-area. Kotva se vztahuje ke **stejnému bodu widgetu** (např. kotva `br` = pravý dolní roh widgetu na pravém dolním rohu oblasti).
- Během tažení se zobrazí overlay `#widget-guides` s 8 slabými tečkami; nejbližší kotva v okruhu **48 px** zoranžoví (`--accent`).
- Po puštění: v okruhu → přichycení (animace 160 ms ease-out); jinak volná pozice, uložená relativně k nejbližší kotvě.
- Výsledek se vždy ořízne do viewportu (minus `--edge`).

### Kolize
Pokud by se obdélník widgetu po puštění protnul s jiným widgetem nebo s `#hud .pill`, widget se animovaně vrátí na původní pozici. Žádné odsouvání ostatních.

### Popisek avataru
`.about-label` se vysouvá směrem ke středu obrazovky: `#btn-about[data-label-side="right"]` (avatar v levé polovině) přepne `right: calc(100% + 10px)` na `left: calc(100% + 10px)`. Atribut nastavuje JS po každém umístění; výchozí desktop = `left` (beze změny), výchozí mobil = popisek se na dotyku nezobrazuje (hover only).

## 4. Uložení, obnovení, nápověda

- **Klíč** `localStorage["pf2026_layout_v1"]`:
  ```json
  { "desktop": { "lang": { "a": "tr", "dx": -64, "dy": 0 } },
    "mobile-portrait": {}, "mobile-landscape": {} }
  ```
  `a` ∈ `tl tc tr ml mr bl bc br`, `dx/dy` v CSS px od kotvy. Čtení/zápis v `try/catch`; neplatná data (neznámá kotva, nečíselné dx/dy, neznámý widget) se ignorují po položkách. Bez úložiště vše funguje, jen se nepamatuje.
- **Změna velikosti / orientace** (`resize`, `orientationchange`, změna `LAYOUT_MOBILE_MQ`): přepočítat pozice pro aktivní profil, oříznout do viewportu. Widget bez uložené pozice v daném profilu = výchozí CSS (inline styly se odstraní).
- **Obnovit rozmístění**: `<li><button type="button" class="link-inline" data-reset-layout hidden>` v `.about-links`. Viditelné jen pokud `hasCustomLayout()` pro aktivní profil. Listener **delegovaný na `document`** (About markup se přepisuje v `applyLanguage`); viditelnost se obnovuje po každém uložení/resetu a po přepnutí jazyka (`app.js` po `applyLanguage` zavolá `PF_WIDGETS.refreshResetButton?.()`). Reset smaže jen aktivní profil.
- **Nápověda**: nová položka v kroku `step-controls` (info okno): „Ovládací prvky můžeš přesunout — podrž je a táhni.“ + EN překlad v `i18n.js`. Při té příležitosti oprava zastaralé zmínky o minimalizaci okna (tlačítko už neexistuje).
- Texty tlačítka obnovení: v markupu About (CS) a `i18n.js` (EN) — žádný nový `CS_UI` klíč není potřeba, protože jde o markup.

## 5. Vrstvy (z-index)

| Vrstva | z-index |
|---|---|
| HUD, prefetch čip | 20 |
| Widgety (sjednoceno; dnes 45–47) | 46 |
| `#widget-guides` | 54 |
| Zvednutý widget | 55 |
| Okna | 60+ |

## 6. Přístupnost a pohyb

- `prefers-reduced-motion`: bez scale při zvednutí a bez animace přichycení/návratu (okamžité umístění).
- Přesun je čistě kosmetický; klávesnicové ovládání se nemění, ovládání zůstává dostupné ve výchozích pozicích.

## 7. Dotčené soubory

- `web/widgets.js` — nový.
- `web/index.html` — `data-widget`, `data-no-drag`, tlačítko obnovení, nápověda, `<script defer src="widgets.js?v=4">`, `ASSET_VER` 3 → 4 u všech assetů.
- `web/styles.css` — §1 tokeny; přepsané §5–8 (rozměry + výchozí pozice); §9 mobilní šířka HUD; §11–13 `--radius-sm`; §14 odstranění 560px hacku; nová **§16 Widgets** (lifted, guides, label side, touch zabezpečení); aktualizace indexu v hlavičce.
- `web/i18n.js` — EN pro nápovědu a tlačítko obnovení.
- `web/app.js` — jen volání `PF_WIDGETS.refreshResetButton?.()` po `applyLanguage`.
- `CLAUDE.md` — sekce o widgetech, `ASSET_VER = 4`.

## 8. Ověření (ruční, v Chromu)

Desktop a emulace telefonu (portrait i landscape):
1. Výchozí rozmístění odpovídá náčrtům; všechny widgety jsou 48 px vysoké/široké; nic se nepřekrývá (ani s HUD na 320px šířce).
2. Ťuknutí na lokaci / jazyk / avatar / `i` funguje beze změny.
3. Podržení `+`/`−` plynule zoomuje, nikdy nezvedne widget.
4. Podržení 400 ms zvedne widget, tažení ukazuje kotvy, přichycení funguje, puštění nevyvolá klik.
5. Puštění přes jiný widget / HUD → návrat.
6. Reload → pozice zachována; jiný profil (otočení) má vlastní pozice.
7. Obnovit rozmístění → výchozí stav, tlačítko zmizí; přežije přepnutí jazyka.
8. Esc během tažení → návrat. Konzole bez chyb.
