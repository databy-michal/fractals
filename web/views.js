/* PF 2027 — views.js: Czech notes for the view window, one string per
   paragraph (inline HTML), keyed by set id; English in i18n.js `views`. A set
   without an entry shows t("ui", "viewPlaceholder").

   Written by the text editor (studio/texts.js): the object must stay valid JSON.
   After a manual edit change its ?v= in index.html (the editor does it itself). */
window.PF_VIEWS = {
    "seahorse_valley": [
        "Údolí mořských koníků je jedním z nejoblíbenějších cílů hlubokých zoomů. Okraje množiny se tu stáčejí do dvojitých spirál s ocásky, které připomínají mořské koníky.",
        "Spirály se opakují ve stále menších měřítcích, ale nikdy ne doslova. Mandelbrotova množina je soběpodobná jen přibližně, každá kopie je trochu jiná."
    ],
    "tante_renate": [
        "Místo pochází ze sbírky Paula Bourka „The Mandelbrot at a Glance“ (2002). Bourke u obrázku uvádí jen souřadnice a krátké poděkování: lokaci mu poslala „teta Renate“.",
        "Bod leží v dolní polovině údolí mořských koníků — množina je souměrná podle reálné osy, takže je to zrcadlový protějšek oblasti, kam míří první pohled. Bourke ho ukazuje v záběru širokém asi 1,5·10⁻¹²; náš ponor končí zhruba o řád hlouběji."
    ],
    "elephant": [
        "Sloní údolí leží na pravé straně hlavní kardioidy neboli srdcovky, poblíž jejího hrotu. Výběžky podél údolí se kroutí do chobotů, do útvarů připomínajících řady sloních hlav, které se směrem k hrotu zmenšují.",
        "Množina je kolem středu ponoru asymptoticky soběpodobná, takže se motiv sloní hlavy vrací zhruba při každém devatenáctinásobném přiblížení, pokaždé pootočený. „Asymptoticky soběpodobná“ znamená, že podobnost je tím přesnější, čím hlouběji jsme."
    ],
    "feigenbaum": [
        "Feigenbaumův bod nás zavede do smrkového lesa nad horským plesem. Leží na reálné ose tam, kde končí kaskáda zdvojování period.",
        "Ke kardioidě (srdcovce) přiléhá zleva řada kruhovitých částí, každá k té předchozí. Postupně se zmenšují a poměr jejich velikostí se blíží 4,669. To je Feigenbaumova konstanta δ, stejná pro celou třídu dynamických systémů, od kapajícího kohoutku po populační modely.",
        "Přímo do bodu samotného se ponořit nejde, počet iterací tam s každým přiblížením roste příliš rychle. Míříme proto na jeho souseda o tři desetitisíciny vlevo."
    ],
    "deep": [
        "Hluboký pohled k levému okraji množiny, malinký kousek od jejího konce. Velmi dlouho to vypadá, že tam nic moc není, prázdná chodba, stíny sloupoví, až najednou, skoro ke konci našeho pohledu, paprsky světla do všech světových stran a je tam najednou znovu úplně všechno."
    ],
    "star_islands": [
        "Tento kousek jsem našel, když jsem hledal místo, kde by byly k vidění Juliovy množiny, příbuzné té Mandelbrotově. Nezdá se mi, že by tam byly patrné, nicméně i tak je to moc hezký ponor.",
        "Na štíhlých vláknech hvězdovitých výběžků je hezky pozorovatelná ta zvláštní kvalita, vlastní celému okraji Mandelbrotovy množiny. I když je obraz v klidu a reálně se nehýbe, jemnost a bohatství struktury způsobí, že na spojení mezi lidským okem a mozkem vzniká dojem jakési pulzující živosti, ne nepodobný delikátním chapadlům láčkovců, chmýří pampelišky ve větru či tepající síti vlásečnic pod kůží."
    ]
};
