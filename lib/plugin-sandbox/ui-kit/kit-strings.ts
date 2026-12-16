// The kit's own accessible names ("Clear", "Remove …"). The kit runs in the
// plugin iframe, which has no copy of the app's catalog, so its few strings
// live here, one table per app locale. kit-strings.test.ts checks that every
// locale in locales/ has every key.

type BaseKey = 'remove' | 'remove_named' | 'clear' | 'clear_search' | 'open' | 'close';
type PartKey = 'no_results' | 'loading' | 'try_again' | 'more' | 'send' | 'stop' | 'choose_file';
export type KitKey = BaseKey | PartKey;

const BASE_STRINGS: Record<string, Record<BaseKey, string>> = {
  en: { remove: 'Remove', remove_named: 'Remove {name}', clear: 'Clear', clear_search: 'Clear search', open: 'Open list', close: 'Close list' },
  de: { remove: 'Entfernen', remove_named: '{name} entfernen', clear: 'Leeren', clear_search: 'Suche leeren', open: 'Liste öffnen', close: 'Liste schließen' },
  el: { remove: 'Αφαίρεση', remove_named: 'Αφαίρεση {name}', clear: 'Εκκαθάριση', clear_search: 'Εκκαθάριση αναζήτησης', open: 'Άνοιγμα λίστας', close: 'Κλείσιμο λίστας' },
  ar: { remove: 'إزالة', remove_named: 'إزالة {name}', clear: 'مسح', clear_search: 'مسح البحث', open: 'فتح القائمة', close: 'إغلاق القائمة' },
  ca: { remove: 'Treu', remove_named: 'Treu {name}', clear: 'Esborra', clear_search: 'Esborra la cerca', open: 'Obre la llista', close: 'Tanca la llista' },
  cs: { remove: 'Odebrat', remove_named: 'Odebrat {name}', clear: 'Vymazat', clear_search: 'Vymazat hledání', open: 'Otevřít seznam', close: 'Zavřít seznam' },
  da: { remove: 'Fjern', remove_named: 'Fjern {name}', clear: 'Ryd', clear_search: 'Ryd søgning', open: 'Åbn liste', close: 'Luk liste' },
  es: { remove: 'Quitar', remove_named: 'Quitar {name}', clear: 'Borrar', clear_search: 'Borrar búsqueda', open: 'Abrir lista', close: 'Cerrar lista' },
  et: { remove: 'Eemalda', remove_named: 'Eemalda {name}', clear: 'Tühjenda', clear_search: 'Tühjenda otsing', open: 'Ava loend', close: 'Sulge loend' },
  fa: { remove: 'حذف', remove_named: 'حذف {name}', clear: 'پاک کردن', clear_search: 'پاک کردن جستجو', open: 'باز کردن فهرست', close: 'بستن فهرست' },
  fr: { remove: 'Retirer', remove_named: 'Retirer {name}', clear: 'Effacer', clear_search: 'Effacer la recherche', open: 'Ouvrir la liste', close: 'Fermer la liste' },
  he: { remove: 'הסרה', remove_named: 'הסרת {name}', clear: 'ניקוי', clear_search: 'ניקוי החיפוש', open: 'פתיחת הרשימה', close: 'סגירת הרשימה' },
  hu: { remove: 'Eltávolítás', remove_named: '{name} eltávolítása', clear: 'Törlés', clear_search: 'Keresés törlése', open: 'Lista megnyitása', close: 'Lista bezárása' },
  it: { remove: 'Rimuovi', remove_named: 'Rimuovi {name}', clear: 'Cancella', clear_search: 'Cancella la ricerca', open: 'Apri elenco', close: 'Chiudi elenco' },
  ja: { remove: '削除', remove_named: '{name} を削除', clear: 'クリア', clear_search: '検索をクリア', open: '一覧を開く', close: '一覧を閉じる' },
  ko: { remove: '삭제', remove_named: '{name} 삭제', clear: '지우기', clear_search: '검색 지우기', open: '목록 열기', close: '목록 닫기' },
  lv: { remove: 'Noņemt', remove_named: 'Noņemt {name}', clear: 'Notīrīt', clear_search: 'Notīrīt meklēšanu', open: 'Atvērt sarakstu', close: 'Aizvērt sarakstu' },
  mn: { remove: 'Хасах', remove_named: '{name}-г хасах', clear: 'Цэвэрлэх', clear_search: 'Хайлтыг цэвэрлэх', open: 'Жагсаалт нээх', close: 'Жагсаалт хаах' },
  nb: { remove: 'Fjern', remove_named: 'Fjern {name}', clear: 'Tøm', clear_search: 'Tøm søket', open: 'Åpne listen', close: 'Lukk listen' },
  nn: { remove: 'Fjern', remove_named: 'Fjern {name}', clear: 'Tøm', clear_search: 'Tøm søket', open: 'Opne lista', close: 'Lukk lista' },
  nl: { remove: 'Verwijderen', remove_named: '{name} verwijderen', clear: 'Wissen', clear_search: 'Zoekopdracht wissen', open: 'Lijst openen', close: 'Lijst sluiten' },
  pl: { remove: 'Usuń', remove_named: 'Usuń {name}', clear: 'Wyczyść', clear_search: 'Wyczyść wyszukiwanie', open: 'Otwórz listę', close: 'Zamknij listę' },
  pt: { remove: 'Remover', remove_named: 'Remover {name}', clear: 'Limpar', clear_search: 'Limpar pesquisa', open: 'Abrir lista', close: 'Fechar lista' },
  ro: { remove: 'Elimină', remove_named: 'Elimină {name}', clear: 'Golește', clear_search: 'Golește căutarea', open: 'Deschide lista', close: 'Închide lista' },
  ru: { remove: 'Удалить', remove_named: 'Удалить {name}', clear: 'Очистить', clear_search: 'Очистить поиск', open: 'Открыть список', close: 'Закрыть список' },
  sk: { remove: 'Odstrániť', remove_named: 'Odstrániť {name}', clear: 'Vymazať', clear_search: 'Vymazať hľadanie', open: 'Otvoriť zoznam', close: 'Zavrieť zoznam' },
  sl: { remove: 'Odstrani', remove_named: 'Odstrani {name}', clear: 'Počisti', clear_search: 'Počisti iskanje', open: 'Odpri seznam', close: 'Zapri seznam' },
  sv: { remove: 'Ta bort', remove_named: 'Ta bort {name}', clear: 'Rensa', clear_search: 'Rensa sökning', open: 'Öppna lista', close: 'Stäng lista' },
  th: { remove: 'นำออก', remove_named: 'นำ {name} ออก', clear: 'ล้าง', clear_search: 'ล้างการค้นหา', open: 'เปิดรายการ', close: 'ปิดรายการ' },
  tr: { remove: 'Kaldır', remove_named: '{name} öğesini kaldır', clear: 'Temizle', clear_search: 'Aramayı temizle', open: 'Listeyi aç', close: 'Listeyi kapat' },
  uk: { remove: 'Вилучити', remove_named: 'Вилучити {name}', clear: 'Очистити', clear_search: 'Очистити пошук', open: 'Відкрити список', close: 'Закрити список' },
  vi: { remove: 'Xóa', remove_named: 'Xóa {name}', clear: 'Xóa hết', clear_search: 'Xóa tìm kiếm', open: 'Mở danh sách', close: 'Đóng danh sách' },
  zh: { remove: '移除', remove_named: '移除 {name}', clear: '清除', clear_search: '清除搜索', open: '打开列表', close: '关闭列表' },
  'zh-TW': { remove: '移除', remove_named: '移除 {name}', clear: '清除', clear_search: '清除搜尋', open: '開啟清單', close: '關閉清單' },
};

// The strings of the newer parts (Menu, ErrorState, ChatInput, FileButton). The
// date fields' and colour picker's strings load with them (kit-strings-extra.ts).
const PART_STRINGS: Record<string, Record<PartKey, string>> = {
  en: { no_results: 'No results', loading: 'Loading', try_again: 'Try again', more: 'More', send: 'Send', stop: 'Stop', choose_file: 'Choose file' },
  de: { no_results: 'Keine Treffer', loading: 'Wird geladen', try_again: 'Erneut versuchen', more: 'Mehr', send: 'Senden', stop: 'Stopp', choose_file: 'Datei auswählen' },
  el: { no_results: 'Κανένα αποτέλεσμα', loading: 'Φόρτωση', try_again: 'Δοκιμάστε ξανά', more: 'Περισσότερα', send: 'Αποστολή', stop: 'Διακοπή', choose_file: 'Επιλογή αρχείου' },
  ar: { no_results: 'لا توجد نتائج', loading: 'جارٍ التحميل', try_again: 'أعد المحاولة', more: 'المزيد', send: 'إرسال', stop: 'إيقاف', choose_file: 'اختيار ملف' },
  ca: { no_results: 'Cap resultat', loading: 'S\'està carregant', try_again: 'Torna-ho a provar', more: 'Més', send: 'Envia', stop: 'Atura', choose_file: 'Tria un fitxer' },
  cs: { no_results: 'Žádné výsledky', loading: 'Načítání', try_again: 'Zkusit znovu', more: 'Další', send: 'Odeslat', stop: 'Zastavit', choose_file: 'Vybrat soubor' },
  da: { no_results: 'Ingen resultater', loading: 'Indlæser', try_again: 'Prøv igen', more: 'Mere', send: 'Send', stop: 'Stop', choose_file: 'Vælg fil' },
  es: { no_results: 'Sin resultados', loading: 'Cargando', try_again: 'Reintentar', more: 'Más', send: 'Enviar', stop: 'Detener', choose_file: 'Elegir archivo' },
  et: { no_results: 'Tulemusi pole', loading: 'Laadimine', try_again: 'Proovi uuesti', more: 'Rohkem', send: 'Saada', stop: 'Peata', choose_file: 'Vali fail' },
  fa: { no_results: 'نتیجه‌ای نیست', loading: 'در حال بارگذاری', try_again: 'دوباره تلاش کنید', more: 'بیشتر', send: 'ارسال', stop: 'توقف', choose_file: 'انتخاب فایل' },
  fr: { no_results: 'Aucun résultat', loading: 'Chargement', try_again: 'Réessayer', more: 'Plus', send: 'Envoyer', stop: 'Arrêter', choose_file: 'Choisir un fichier' },
  he: { no_results: 'אין תוצאות', loading: 'טוען', try_again: 'לנסות שוב', more: 'עוד', send: 'שליחה', stop: 'עצירה', choose_file: 'בחירת קובץ' },
  hu: { no_results: 'Nincs találat', loading: 'Betöltés', try_again: 'Újrapróbálás', more: 'Továbbiak', send: 'Küldés', stop: 'Leállítás', choose_file: 'Fájl kiválasztása' },
  it: { no_results: 'Nessun risultato', loading: 'Caricamento', try_again: 'Riprova', more: 'Altro', send: 'Invia', stop: 'Interrompi', choose_file: 'Scegli file' },
  ja: { no_results: '結果なし', loading: '読み込み中', try_again: '再試行', more: 'その他', send: '送信', stop: '停止', choose_file: 'ファイルを選択' },
  ko: { no_results: '결과 없음', loading: '불러오는 중', try_again: '다시 시도', more: '더 보기', send: '보내기', stop: '중지', choose_file: '파일 선택' },
  lv: { no_results: 'Nav rezultātu', loading: 'Ielādē', try_again: 'Mēģināt vēlreiz', more: 'Vairāk', send: 'Sūtīt', stop: 'Apturēt', choose_file: 'Izvēlēties failu' },
  mn: { no_results: 'Илэрц алга', loading: 'Ачаалж байна', try_again: 'Дахин оролдох', more: 'Бусад', send: 'Илгээх', stop: 'Зогсоох', choose_file: 'Файл сонгох' },
  nb: { no_results: 'Ingen treff', loading: 'Laster inn', try_again: 'Prøv igjen', more: 'Mer', send: 'Send', stop: 'Stopp', choose_file: 'Velg fil' },
  nn: { no_results: 'Ingen treff', loading: 'Lastar inn', try_again: 'Prøv igjen', more: 'Meir', send: 'Send', stop: 'Stopp', choose_file: 'Vel fil' },
  nl: { no_results: 'Geen resultaten', loading: 'Laden', try_again: 'Opnieuw proberen', more: 'Meer', send: 'Verzenden', stop: 'Stoppen', choose_file: 'Bestand kiezen' },
  pl: { no_results: 'Brak wyników', loading: 'Wczytywanie', try_again: 'Spróbuj ponownie', more: 'Więcej', send: 'Wyślij', stop: 'Zatrzymaj', choose_file: 'Wybierz plik' },
  pt: { no_results: 'Sem resultados', loading: 'A carregar', try_again: 'Tentar novamente', more: 'Mais', send: 'Enviar', stop: 'Parar', choose_file: 'Escolher ficheiro' },
  ro: { no_results: 'Niciun rezultat', loading: 'Se încarcă', try_again: 'Încearcă din nou', more: 'Mai mult', send: 'Trimite', stop: 'Oprește', choose_file: 'Alege fișierul' },
  ru: { no_results: 'Ничего не найдено', loading: 'Загрузка', try_again: 'Повторить', more: 'Ещё', send: 'Отправить', stop: 'Остановить', choose_file: 'Выбрать файл' },
  sk: { no_results: 'Žiadne výsledky', loading: 'Načítava sa', try_again: 'Skúsiť znova', more: 'Viac', send: 'Odoslať', stop: 'Zastaviť', choose_file: 'Vybrať súbor' },
  sl: { no_results: 'Ni zadetkov', loading: 'Nalaganje', try_again: 'Poskusi znova', more: 'Več', send: 'Pošlji', stop: 'Ustavi', choose_file: 'Izberi datoteko' },
  sv: { no_results: 'Inga resultat', loading: 'Läser in', try_again: 'Försök igen', more: 'Mer', send: 'Skicka', stop: 'Stoppa', choose_file: 'Välj fil' },
  th: { no_results: 'ไม่พบผลลัพธ์', loading: 'กำลังโหลด', try_again: 'ลองอีกครั้ง', more: 'เพิ่มเติม', send: 'ส่ง', stop: 'หยุด', choose_file: 'เลือกไฟล์' },
  tr: { no_results: 'Sonuç yok', loading: 'Yükleniyor', try_again: 'Yeniden dene', more: 'Diğer', send: 'Gönder', stop: 'Durdur', choose_file: 'Dosya seç' },
  uk: { no_results: 'Нічого не знайдено', loading: 'Завантаження', try_again: 'Спробувати ще раз', more: 'Ще', send: 'Надіслати', stop: 'Зупинити', choose_file: 'Вибрати файл' },
  vi: { no_results: 'Không có kết quả', loading: 'Đang tải', try_again: 'Thử lại', more: 'Thêm', send: 'Gửi', stop: 'Dừng', choose_file: 'Chọn tệp' },
  zh: { no_results: '无结果', loading: '正在加载', try_again: '重试', more: '更多', send: '发送', stop: '停止', choose_file: '选择文件' },
  'zh-TW': { no_results: '無結果', loading: '正在載入', try_again: '重試', more: '更多', send: '傳送', stop: '停止', choose_file: '選擇檔案' },
};

export const KIT_STRINGS: Record<string, Record<KitKey, string>> = Object.fromEntries(
  Object.keys(BASE_STRINGS).map((locale) => [locale, { ...BASE_STRINGS[locale], ...PART_STRINGS[locale] }]),
);

/** The app language the runtime set (applyLocale in runtime.tsx), else English. */
export function kitLocale(): string {
  return (globalThis as unknown as { __PLUGIN_LOCALE__?: string }).__PLUGIN_LOCALE__ || 'en';
}

/** A kit string in the app's language: the exact locale, then its language, then English. */
export function kitString(key: KitKey, vars: Record<string, string> = {}): string {
  return kitStringFor(kitLocale(), key, vars);
}

/** The same in a given locale: the host draws a few parts for the kit (the floating list) in the app's language. */
export function kitStringFor(locale: string, key: KitKey, vars: Record<string, string> = {}): string {
  return lookUp(KIT_STRINGS, locale, key, vars);
}

/** A string from a table of tables by locale: the exact locale, then its language, then English. */
export function lookUp<K extends string>(tables: Record<string, Record<K, string>>, locale: string, key: K, vars: Record<string, string> = {}): string {
  const table = tables[locale] ?? tables[locale.split('-')[0]] ?? tables.en;
  return (table[key] ?? tables.en[key]).replace(/\{(\w+)\}/g, (m, name: string) => vars[name] ?? m);
}
