/* PF 2027 — views.js: Czech notes for the view window, one string per
   paragraph (inline HTML), keyed by set id; English in i18n.js `views`. A set
   without an entry shows t("ui", "viewPlaceholder").

   Written by the text editor (studio/texts.js): the object must stay valid JSON.
   After a manual edit change its ?v= in index.html (the editor does it itself). */
window.PF_VIEWS = {
    "seahorse_valley": [
        "Údolí mořských koníků je zářez mezi hlavní kardioidou a velkým kruhem periody 2, kolem bodu −0,75 na reálné ose. Okraje množiny se tu stáčejí do dvojitých spirál s ocásky, které připomínají mořské koníky — odtud název.",
        "Ponor míří k jednomu z nejoblíbenějších cílů hlubokých zoomů. Spirály se opakují ve stále menších měřítcích, ale nikdy ne doslova: Mandelbrotova množina je soběpodobná jen přibližně, každá kopie je trochu jiná."
    ],
    "tante_renate": [
        "Místo pochází ze sbírky Paula Bourka „The Mandelbrot at a Glance“ (2002). Bourke u obrázku uvádí jen souřadnice a krátké poděkování: lokaci mu poslala „teta Renate“.",
        "Bod leží v dolní polovině údolí mořských koníků — množina je souměrná podle reálné osy, takže je to zrcadlový protějšek oblasti, kam míří první pohled. Bourke ho ukazuje v záběru širokém asi 1,5·10⁻¹²; náš ponor končí zhruba o řád hlouběji."
    ],
    "elephant": [
        "Sloní údolí leží na pravé straně hlavní kardioidy, poblíž jejího hrotu v bodě ¼. Výběžky podél údolí se kroutí do chobotů — řady sloních hlav, které se směrem k hrotu zmenšují.",
        "Střed ponoru jsme dopočítali: je to Misiurewiczův bod M(7,5), kde se orbita nuly po sedmi krocích usadí na odpudivém cyklu délky 5. Množina je kolem něj asymptoticky soběpodobná, takže zoom nikdy neskončí v černé ploše — zhruba každé čtyři oktávy se motiv vrací, pokaždé pootočený."
    ],
    "feigenbaum": [
        "Feigenbaumův bod (−1,4011551890…) leží na reálné ose tam, kde končí kaskáda zdvojování period: kruhy period 1, 2, 4, 8, 16… se postupně zmenšují zhruba 4,669krát. To je Feigenbaumova konstanta δ, stejná pro celou třídu dynamických systémů, od kapajícího kohoutku po populační modely.",
        "Přímo do bodu samotného ponořit nejde, počet iterací tam s každým přiblížením roste tak rychle, že by hluboké snímky zčernaly. Míříme proto na jeho souseda o tři desetitisíciny vlevo, Misiurewiczův bod M(33,16): orbita nuly se po 33 krocích usadí na odpudivém cyklu délky 16. V tomto bodě se 32 chaotických pásů slévá v 16 a tyto body se k Feigenbaumovu blíží se stejným poměrem δ. Kolem něj je množina asymptoticky soběpodobná, takže ponor neskončí v černé ploše."
    ],
    "deep": [
        "Hluboký pohled k levému okraji množiny, malinký kousek od jejího konce. Velmi dlouho to vypadá, že tam nic moc není, prázdná chodba, stíny sloupoví, až najednou, skoro ke konci našeho pohledu, paprsky světla do všech světových  stran a je tam najednou znovu úplně všechno."
    ]
};
