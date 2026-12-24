# Domowe Zadania

Rodzinna aplikacja do obowiązków domowych: jedno zadanie naraz, „Przypomnij za 10/20/30 min” bez kary, prośba o pomoc i licznik ustnych przypomnień rodzica. Działa w przeglądarce telefonu i instaluje się na ekranie głównym (PWA), z powiadomieniami push.

## Jak to działa
- **Front-end**: statyczne pliki (`index.html`, `app.js`, `styles.css`, `sw.js`), hostowane na GitHub Pages.
- **Baza i logowanie**: Supabase. Każdy telefon loguje się anonimowo i dołącza do rodziny kodem zaproszenia. Dostęp pilnują reguły RLS (`supabase/migrations/001_domowe_zadania.sql`).
- **Przypomnienia**: funkcja `supabase/functions/dz-reminders` uruchamiana co minutę przez `pg_cron` wysyła Web Push: po odłożeniu zadania, o godzinie pierwszego przypomnienia i przy prośbie o pomoc (do rodziców).
- **Uporczywe przypomnienia**: jeśli dziecko nic nie zrobi, przypomnienie o zadaniu (i powrót odłożonego zadania) wraca co 5 minut przez najwyżej 2 godziny, aż zadanie będzie zrobione, rozpoczęte albo odłożone. Odłożenie zatrzymuje powtórki bez kary. Każde powtórzenie to nowe powiadomienie (dźwięk i długa wibracja), zostaje na ekranie, ma przyciski „Zrobione” i „Za 15 min”. Zmiana: `dz_config` klucze `remind_every` (minuty) i `remind_for` (minuty). Aplikacja przy każdym otwarciu sama odnawia rejestrację powiadomień.

## iPhone
Push działa na iOS 16.4+ tylko po dodaniu aplikacji do ekranu początkowego (Safari → Udostępnij → Do ekranu początkowego).

## Ustawienia w Supabase
- Authentication → Sign In / Providers → włącz **Allow anonymous sign-ins**.

## Dziennik eduVULCAN (eksperymentalne)
- Funkcja `supabase/functions/dz-dziennik` (3× dziennie przez `pg_cron`, migracja `003_dz_dziennik.sql`) pobiera zadania domowe i sprawdziany na 14 dni i zakłada z nich jednorazowe karty dziecka.
- Rodzic łączy dziennik w widoku „Dla rodzica”, wklejając dane ze strony `eduvulcan.pl/api/ap`. Hasło nie trafia na serwer: funkcja rejestruje się w eduVULCAN jako kolejny telefon (klucz RSA w tabeli `dz_school_links`, dostęp tylko dla roli serwisowej).
- To nieoficjalne API aplikacji mobilnej (za iris, dampud/vulcan, hebece). Może przestać działać po zmianach VULCAN; błąd widać w panelu rodzica.
- Funkcje `dz-reminders` i `dz-dziennik` wdrażane z wyłączoną weryfikacją JWT (same sprawdzają sekret crona albo zalogowanego rodzica).

## Wygląd
- Każdy domownik wybiera wygląd w Ustawieniach (Morski, Ciepły poranek, Nocny granat, Kolorowe klocki, Pikselowy świat, Klockowy plac, Pastelowy kotek, Wojownik ninja). Wybór zapamiętuje telefon osobno dla każdej osoby; domyślnie rodzic ma Morski, dziecko Kolorowe klocki.
- Każdy wygląd to plik w `themes/`, ładowany po `styles.css` i nadpisujący jego kolory, czcionki i kształty.

## Pomocnik AI
- „Potrzebuję pomocy” daje wybór: pomoc rodzica (jak dotąd) albo Pomocnik AI. Pomocnik prowadzi dziecko pytaniami i nie podaje gotowej odpowiedzi.
- Funkcja `supabase/functions/dz-pomocnik` (wdrażana z wyłączoną weryfikacją JWT; zadanie czyta tokenem dziecka przez RLS, więc obce zadania są niewidoczne) woła Claude API. Klucz `ANTHROPIC_API_KEY` ustawia się w Supabase → Edge Functions → Secrets; bez niego Pomocnik odpowiada, że nie jest włączony.
- Limity na rozmowę: 30 wiadomości, 800 znaków na wiadomość.

## Budzik
- Rodzic w widoku „Dla rodzica” → „⏰ Budziki” ustawia godzinę, dni, dziecko i sposób wyłączania (matematyka łatwa / do 100 / tabliczka mnożenia albo przepisanie losowego kodu, 2–5 zadań). Może budzik wyłączyć, zmienić i usunąć.
- Dziecko nie może zmienić ani usunąć budzika (RLS: zapis w `dz_alarms` tylko dla rodzica). Wyłącza go tylko funkcja `dz_alarm_answer`, która sprawdza odpowiedzi na serwerze; odpowiedzi leżą w `dz_alarm_rings` bez dostępu z przeglądarki. Zła odpowiedź daje nowe zadanie.
- `dz-reminders` wysyła push do dziecka co minutę od ustawionej godziny, aż zadania będą rozwiązane (najdłużej 60 min), a po 15 minutach raz powiadamia rodziców.
- Po otwarciu aplikacji: pełny ekran, głośny sygnał (2,6/3,2 kHz, pełna skala, generowany WAV w elemencie `<audio>`, bo na iPhonie media grają mimo przełącznika wyciszenia, a Web Audio nie), wibracje na Androidzie, ekran nie gaśnie. Głośność = głośność multimediów telefonu; przeglądarka nie podgłośni ponad nią.
- „🌙 Tryb nocny” u dziecka: przed snem stuknięcie odblokowuje dźwięk (cisza w pętli), ekran jest czarny z zegarem i nie gaśnie (Wake Lock). O czasie budzik dzwoni w aplikacji bez kolejnego stuknięcia, także na wyciszonym telefonie. Wymaga otwartej aplikacji i ładowarki.
- „🔊 Sprawdź głośność” gra sygnał przez 3 sekundy.
- Ograniczenia PWA: przy zablokowanym telefonie słychać tylko zwykły dźwięk powiadomienia, raz na minutę. Głośny alarm gra dopiero po otwarciu aplikacji (przeglądarka wymaga stuknięcia). Tryb „Nie przeszkadzać” / skupienie wycisza powiadomienia.
- Migracja: `supabase/migrations/004_dz_budzik.sql`.

## Komunikat do dziecka
- Rodzic w widoku „Dla rodzica” → „📢 Komunikat do dziecka” wpisuje wiadomość (do 300 znaków), wybiera dziecko (albo wszystkie dzieci) i sposób wyłączania. Domyślnie ten sam co w budziku dziecka.
- Komunikat to jednorazowy budzik (`dz_alarms` z `message` i `ring_on`), tworzony funkcją `dz_send_message` według strefy czasowej rodziny. Dzwoni od razu i dokładnie jak budzik: push dwa razy na minutę z treścią wiadomości (`dz-reminders`), pełny ekran z wiadomością i zadaniami w aplikacji, Budzik DZ na Androidzie. Wyłącza go tylko `dz_alarm_answer` (rozwiązane zadania), rodzic przyciskiem „Zatrzymaj” albo upływ 60 minut. Po 15 minutach rodzice dostają znać.
- W kilka sekund: po wysłaniu komunikatu baza sama woła `dz-reminders` z `{"ring": id}` (wyzwalacz z migracji `009_dz_komunikat_od_razu.sql`), więc powiadomienie nie czeka na minutowego crona. Budzik DZ trzyma otwarte długie zapytanie do funkcji `dz-czekaj` (wdrażana z wyłączoną weryfikacją JWT, sprawdza tajny klucz urządzenia), która odpowiada, gdy tylko zmienią się budziki dziecka. Sprawdzanie co 5 minut zostaje jako zapas.
- Komunikaty starsze niż 30 dni usuwają się przy wysyłaniu kolejnego.
- Migracja: `supabase/migrations/008_dz_komunikat.sql`, potem ponowne wdrożenie `dz-reminders`.

## Sprawdzian próbny
- Rodzic w widoku „Dla rodzica” → „📝 Sprawdzian próbny” wybiera dziecko, klasę (podpowiadana z dziennika), źródło: wpisany temat albo wpis z dziennika (zapowiedziany sprawdzian, kartkówka, zadanie domowe), przedmiot, liczbę pytań (od 5 do 20), poziom i rodzaje pytań (A, B, C, D, prawda/fałsz, luki, otwarte).
- „Z dziennika” znaczy tylko to, co eduVULCAN przysłał do aplikacji: rodzaj wpisu, przedmiot, termin i opis nauczyciela. Ocen ani tematów lekcji aplikacja nie pobiera. Gdy opis nie jest tematem (np. „przynieś kalkulator”) albo go brak, generator nie zgaduje i prosi o temat.
- Funkcja `supabase/functions/dz-sprawdzian` (wdrażana z wyłączoną weryfikacją JWT, sama sprawdza, że woła rodzic; wpis z dziennika czyta przez RLS) woła Claude API z odpowiedzią w ustalonym schemacie JSON. Klucz `ANTHROPIC_API_KEY` ten sam co dla Pomocnika.
- Podgląd w aplikacji (z odpowiedziami do odsłonięcia) i dwa PDF-y: arkusz ucznia i klucz odpowiedzi z wyjaśnieniami. PDF robi w przeglądarce pdfmake (czcionka Roboto z polskimi znakami), ładowany z jsDelivr dopiero po stuknięciu. W aplikacji na Androida PDF trafia do Pobranych i otwiera się w przeglądarce PDF (most `DZAndroid.savePdf`, nowa wersja APK).
- Ostatni sprawdzian zostaje na tym telefonie do usunięcia. Bez migracji SQL.

## Wyciszenie grup powiadomień
- Rodzic w widoku „Dla rodzica” → „🔕 Wyciszenie powiadomień” ma dwa suwaki: zadania szkolne (karty z dziennika, `source = 'eduvulcan'`) i zadania domowe (wszystko inne). Opcjonalnie data „do dnia”: po niej grupa włącza się sama.
- Ustawienie jest wspólne dla rodziny (kolumny `mute_*` w `dz_families`, funkcja `dz_set_mute`, tylko rodzic). Nic nie jest kasowane: zadania zostają widoczne, a `dz-reminders` nie wysyła z wyciszonej grupy przypomnień, powtórek, przypomnień po odłożeniu, podsumowań ani wiadomości „zrobione” do rodziców. Prośba o pomoc, budziki, komunikaty i wołanie działają zawsze. Działa tak samo dla Web Push i aplikacji na Androida, bo filtruje serwer.
- Dziecko widzi u siebie informację, że rodzic wyciszył grupę, a przy sekcji jest 🔕.
- Migracja: `supabase/migrations/015_dz_wyciszenie_grup.sql`, potem ponowne wdrożenie `dz-reminders`.

## Aplikacja na Androida

Folder `android/`: cała aplikacja w WebView z natywnymi powiadomieniami (bez Chrome i Web Push, przez skrzynkę
`dz_native_inbox` z migracji `011_dz_android_powiadomienia.sql` i długie zapytanie `dz-czekaj`), budzikiem i ekranem
ustawień telefonu z krokami dla Xiaomi. Szczegóły w `android/README.md`.
