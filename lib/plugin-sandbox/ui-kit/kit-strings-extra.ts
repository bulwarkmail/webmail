// The strings of the kit parts that load on first use (lazy.tsx): the date
// field's and the colour picker's. Kept out of kit-strings.ts, which every
// slot frame loads. plugin-ui-kit-a11y.test.tsx checks every locale has every key.

import { kitLocale, lookUp } from './kit-strings';

type ExtraKey =
  | 'pick_date'
  | 'prev_month'
  | 'next_month'
  | 'color_light'
  | 'color_dark'
  | 'red'
  | 'orange'
  | 'amber'
  | 'yellow'
  | 'lime'
  | 'green'
  | 'teal'
  | 'cyan'
  | 'blue'
  | 'indigo'
  | 'purple'
  | 'pink'
  | 'gray'
;

export const KIT_EXTRA_STRINGS: Record<string, Record<ExtraKey, string>> = {
  en: { pick_date: 'Pick a date', prev_month: 'Previous month', next_month: 'Next month', color_light: '{color}, light', color_dark: '{color}, dark', red: 'Red', orange: 'Orange', amber: 'Amber', yellow: 'Yellow', lime: 'Lime', green: 'Green', teal: 'Teal', cyan: 'Cyan', blue: 'Blue', indigo: 'Indigo', purple: 'Purple', pink: 'Pink', gray: 'Grey' },
  de: { pick_date: 'Datum auswählen', prev_month: 'Vorheriger Monat', next_month: 'Nächster Monat', color_light: '{color}, hell', color_dark: '{color}, dunkel', red: 'Rot', orange: 'Orange', amber: 'Bernstein', yellow: 'Gelb', lime: 'Limette', green: 'Grün', teal: 'Petrol', cyan: 'Cyan', blue: 'Blau', indigo: 'Indigo', purple: 'Lila', pink: 'Rosa', gray: 'Grau' },
  el: { pick_date: 'Επιλογή ημερομηνίας', prev_month: 'Προηγούμενος μήνας', next_month: 'Επόμενος μήνας', color_light: '{color}, ανοιχτό', color_dark: '{color}, σκούρο', red: 'Κόκκινο', orange: 'Πορτοκαλί', amber: 'Κεχριμπαρί', yellow: 'Κίτρινο', lime: 'Λαχανί', green: 'Πράσινο', teal: 'Πετρόλ', cyan: 'Κυανό', blue: 'Μπλε', indigo: 'Λουλακί', purple: 'Μωβ', pink: 'Ροζ', gray: 'Γκρι' },
  ar: { pick_date: 'اختيار تاريخ', prev_month: 'الشهر السابق', next_month: 'الشهر التالي', color_light: '{color} فاتح', color_dark: '{color} داكن', red: 'أحمر', orange: 'برتقالي', amber: 'كهرماني', yellow: 'أصفر', lime: 'ليموني', green: 'أخضر', teal: 'أخضر مزرق', cyan: 'سماوي', blue: 'أزرق', indigo: 'نيلي', purple: 'بنفسجي', pink: 'وردي', gray: 'رمادي' },
  ca: { pick_date: 'Tria una data', prev_month: 'Mes anterior', next_month: 'Mes següent', color_light: '{color}, clar', color_dark: '{color}, fosc', red: 'Vermell', orange: 'Taronja', amber: 'Ambre', yellow: 'Groc', lime: 'Llima', green: 'Verd', teal: 'Verd blavós', cyan: 'Cian', blue: 'Blau', indigo: 'Indi', purple: 'Lila', pink: 'Rosa', gray: 'Gris' },
  cs: { pick_date: 'Vybrat datum', prev_month: 'Předchozí měsíc', next_month: 'Další měsíc', color_light: '{color}, světlá', color_dark: '{color}, tmavá', red: 'Červená', orange: 'Oranžová', amber: 'Jantarová', yellow: 'Žlutá', lime: 'Limetková', green: 'Zelená', teal: 'Modrozelená', cyan: 'Azurová', blue: 'Modrá', indigo: 'Indigová', purple: 'Fialová', pink: 'Růžová', gray: 'Šedá' },
  da: { pick_date: 'Vælg en dato', prev_month: 'Forrige måned', next_month: 'Næste måned', color_light: '{color}, lys', color_dark: '{color}, mørk', red: 'Rød', orange: 'Orange', amber: 'Rav', yellow: 'Gul', lime: 'Limegrøn', green: 'Grøn', teal: 'Blågrøn', cyan: 'Cyan', blue: 'Blå', indigo: 'Indigo', purple: 'Lilla', pink: 'Lyserød', gray: 'Grå' },
  es: { pick_date: 'Elegir una fecha', prev_month: 'Mes anterior', next_month: 'Mes siguiente', color_light: '{color}, claro', color_dark: '{color}, oscuro', red: 'Rojo', orange: 'Naranja', amber: 'Ámbar', yellow: 'Amarillo', lime: 'Lima', green: 'Verde', teal: 'Verde azulado', cyan: 'Cian', blue: 'Azul', indigo: 'Índigo', purple: 'Morado', pink: 'Rosa', gray: 'Gris' },
  et: { pick_date: 'Vali kuupäev', prev_month: 'Eelmine kuu', next_month: 'Järgmine kuu', color_light: '{color}, hele', color_dark: '{color}, tume', red: 'Punane', orange: 'Oranž', amber: 'Merevaik', yellow: 'Kollane', lime: 'Laimiroheline', green: 'Roheline', teal: 'Sinakasroheline', cyan: 'Tsüaan', blue: 'Sinine', indigo: 'Indigo', purple: 'Lilla', pink: 'Roosa', gray: 'Hall' },
  fa: { pick_date: 'انتخاب تاریخ', prev_month: 'ماه قبل', next_month: 'ماه بعد', color_light: '{color} روشن', color_dark: '{color} تیره', red: 'قرمز', orange: 'نارنجی', amber: 'کهربایی', yellow: 'زرد', lime: 'لیمویی', green: 'سبز', teal: 'سبزآبی', cyan: 'فیروزه‌ای', blue: 'آبی', indigo: 'نیلی', purple: 'بنفش', pink: 'صورتی', gray: 'خاکستری' },
  fr: { pick_date: 'Choisir une date', prev_month: 'Mois précédent', next_month: 'Mois suivant', color_light: '{color}, clair', color_dark: '{color}, foncé', red: 'Rouge', orange: 'Orange', amber: 'Ambre', yellow: 'Jaune', lime: 'Citron vert', green: 'Vert', teal: 'Sarcelle', cyan: 'Cyan', blue: 'Bleu', indigo: 'Indigo', purple: 'Violet', pink: 'Rose', gray: 'Gris' },
  he: { pick_date: 'בחירת תאריך', prev_month: 'החודש הקודם', next_month: 'החודש הבא', color_light: '{color} בהיר', color_dark: '{color} כהה', red: 'אדום', orange: 'כתום', amber: 'ענבר', yellow: 'צהוב', lime: 'ליים', green: 'ירוק', teal: 'טורקיז', cyan: 'ציאן', blue: 'כחול', indigo: 'אינדיגו', purple: 'סגול', pink: 'ורוד', gray: 'אפור' },
  hu: { pick_date: 'Dátum kiválasztása', prev_month: 'Előző hónap', next_month: 'Következő hónap', color_light: '{color}, világos', color_dark: '{color}, sötét', red: 'Piros', orange: 'Narancs', amber: 'Borostyán', yellow: 'Sárga', lime: 'Lime', green: 'Zöld', teal: 'Kékeszöld', cyan: 'Ciánkék', blue: 'Kék', indigo: 'Indigó', purple: 'Lila', pink: 'Rózsaszín', gray: 'Szürke' },
  it: { pick_date: 'Scegli una data', prev_month: 'Mese precedente', next_month: 'Mese successivo', color_light: '{color}, chiaro', color_dark: '{color}, scuro', red: 'Rosso', orange: 'Arancione', amber: 'Ambra', yellow: 'Giallo', lime: 'Lime', green: 'Verde', teal: 'Verde acqua', cyan: 'Ciano', blue: 'Blu', indigo: 'Indaco', purple: 'Viola', pink: 'Rosa', gray: 'Grigio' },
  ja: { pick_date: '日付を選択', prev_month: '前の月', next_month: '次の月', color_light: '{color}（明）', color_dark: '{color}（暗）', red: '赤', orange: 'オレンジ', amber: '琥珀', yellow: '黄', lime: 'ライム', green: '緑', teal: 'ティール', cyan: 'シアン', blue: '青', indigo: '藍', purple: '紫', pink: 'ピンク', gray: 'グレー' },
  ko: { pick_date: '날짜 선택', prev_month: '이전 달', next_month: '다음 달', color_light: '밝은 {color}', color_dark: '어두운 {color}', red: '빨강', orange: '주황', amber: '호박색', yellow: '노랑', lime: '라임', green: '초록', teal: '청록', cyan: '시안', blue: '파랑', indigo: '남색', purple: '보라', pink: '분홍', gray: '회색' },
  lv: { pick_date: 'Izvēlēties datumu', prev_month: 'Iepriekšējais mēnesis', next_month: 'Nākamais mēnesis', color_light: '{color}, gaišs', color_dark: '{color}, tumšs', red: 'Sarkans', orange: 'Oranžs', amber: 'Dzintara', yellow: 'Dzeltens', lime: 'Laima', green: 'Zaļš', teal: 'Zilganzaļš', cyan: 'Ciāns', blue: 'Zils', indigo: 'Indigo', purple: 'Violets', pink: 'Rozā', gray: 'Pelēks' },
  mn: { pick_date: 'Огноо сонгох', prev_month: 'Өмнөх сар', next_month: 'Дараагийн сар', color_light: '{color}, цайвар', color_dark: '{color}, бараан', red: 'Улаан', orange: 'Улбар шар', amber: 'Хув', yellow: 'Шар', lime: 'Шар ногоон', green: 'Ногоон', teal: 'Хөх ногоон', cyan: 'Цэнхэр ногоон', blue: 'Цэнхэр', indigo: 'Хөх ягаан', purple: 'Ягаан', pink: 'Ягаавтар', gray: 'Саарал' },
  nb: { pick_date: 'Velg en dato', prev_month: 'Forrige måned', next_month: 'Neste måned', color_light: '{color}, lys', color_dark: '{color}, mørk', red: 'Rød', orange: 'Oransje', amber: 'Rav', yellow: 'Gul', lime: 'Limegrønn', green: 'Grønn', teal: 'Blågrønn', cyan: 'Cyan', blue: 'Blå', indigo: 'Indigo', purple: 'Lilla', pink: 'Rosa', gray: 'Grå' },
  nn: { pick_date: 'Vel ein dato', prev_month: 'Førre månad', next_month: 'Neste månad', color_light: '{color}, lys', color_dark: '{color}, mørk', red: 'Raud', orange: 'Oransje', amber: 'Rav', yellow: 'Gul', lime: 'Limegrøn', green: 'Grøn', teal: 'Blågrøn', cyan: 'Cyan', blue: 'Blå', indigo: 'Indigo', purple: 'Lilla', pink: 'Rosa', gray: 'Grå' },
  nl: { pick_date: 'Datum kiezen', prev_month: 'Vorige maand', next_month: 'Volgende maand', color_light: '{color}, licht', color_dark: '{color}, donker', red: 'Rood', orange: 'Oranje', amber: 'Amber', yellow: 'Geel', lime: 'Limoen', green: 'Groen', teal: 'Blauwgroen', cyan: 'Cyaan', blue: 'Blauw', indigo: 'Indigo', purple: 'Paars', pink: 'Roze', gray: 'Grijs' },
  pl: { pick_date: 'Wybierz datę', prev_month: 'Poprzedni miesiąc', next_month: 'Następny miesiąc', color_light: '{color}, jasny', color_dark: '{color}, ciemny', red: 'Czerwony', orange: 'Pomarańczowy', amber: 'Bursztynowy', yellow: 'Żółty', lime: 'Limonkowy', green: 'Zielony', teal: 'Morski', cyan: 'Cyjan', blue: 'Niebieski', indigo: 'Indygo', purple: 'Fioletowy', pink: 'Różowy', gray: 'Szary' },
  pt: { pick_date: 'Escolher uma data', prev_month: 'Mês anterior', next_month: 'Mês seguinte', color_light: '{color}, claro', color_dark: '{color}, escuro', red: 'Vermelho', orange: 'Laranja', amber: 'Âmbar', yellow: 'Amarelo', lime: 'Lima', green: 'Verde', teal: 'Azul-petróleo', cyan: 'Ciano', blue: 'Azul', indigo: 'Índigo', purple: 'Roxo', pink: 'Rosa', gray: 'Cinzento' },
  ro: { pick_date: 'Alege o dată', prev_month: 'Luna anterioară', next_month: 'Luna următoare', color_light: '{color}, deschis', color_dark: '{color}, închis', red: 'Roșu', orange: 'Portocaliu', amber: 'Chihlimbar', yellow: 'Galben', lime: 'Lime', green: 'Verde', teal: 'Verde-albăstrui', cyan: 'Cyan', blue: 'Albastru', indigo: 'Indigo', purple: 'Mov', pink: 'Roz', gray: 'Gri' },
  ru: { pick_date: 'Выбрать дату', prev_month: 'Предыдущий месяц', next_month: 'Следующий месяц', color_light: '{color}, светлый', color_dark: '{color}, тёмный', red: 'Красный', orange: 'Оранжевый', amber: 'Янтарный', yellow: 'Жёлтый', lime: 'Лаймовый', green: 'Зелёный', teal: 'Бирюзовый', cyan: 'Голубой', blue: 'Синий', indigo: 'Индиго', purple: 'Фиолетовый', pink: 'Розовый', gray: 'Серый' },
  sk: { pick_date: 'Vybrať dátum', prev_month: 'Predchádzajúci mesiac', next_month: 'Nasledujúci mesiac', color_light: '{color}, svetlá', color_dark: '{color}, tmavá', red: 'Červená', orange: 'Oranžová', amber: 'Jantárová', yellow: 'Žltá', lime: 'Limetková', green: 'Zelená', teal: 'Modrozelená', cyan: 'Azúrová', blue: 'Modrá', indigo: 'Indigová', purple: 'Fialová', pink: 'Ružová', gray: 'Sivá' },
  sl: { pick_date: 'Izberi datum', prev_month: 'Prejšnji mesec', next_month: 'Naslednji mesec', color_light: '{color}, svetla', color_dark: '{color}, temna', red: 'Rdeča', orange: 'Oranžna', amber: 'Jantarna', yellow: 'Rumena', lime: 'Limetna', green: 'Zelena', teal: 'Modrozelena', cyan: 'Cianska', blue: 'Modra', indigo: 'Indigo', purple: 'Vijolična', pink: 'Rožnata', gray: 'Siva' },
  sv: { pick_date: 'Välj ett datum', prev_month: 'Föregående månad', next_month: 'Nästa månad', color_light: '{color}, ljus', color_dark: '{color}, mörk', red: 'Röd', orange: 'Orange', amber: 'Bärnsten', yellow: 'Gul', lime: 'Limegrön', green: 'Grön', teal: 'Blågrön', cyan: 'Cyan', blue: 'Blå', indigo: 'Indigo', purple: 'Lila', pink: 'Rosa', gray: 'Grå' },
  th: { pick_date: 'เลือกวันที่', prev_month: 'เดือนก่อนหน้า', next_month: 'เดือนถัดไป', color_light: '{color}อ่อน', color_dark: '{color}เข้ม', red: 'แดง', orange: 'ส้ม', amber: 'อำพัน', yellow: 'เหลือง', lime: 'เขียวมะนาว', green: 'เขียว', teal: 'เขียวอมฟ้า', cyan: 'ฟ้าอมเขียว', blue: 'น้ำเงิน', indigo: 'คราม', purple: 'ม่วง', pink: 'ชมพู', gray: 'เทา' },
  tr: { pick_date: 'Tarih seç', prev_month: 'Önceki ay', next_month: 'Sonraki ay', color_light: '{color}, açık', color_dark: '{color}, koyu', red: 'Kırmızı', orange: 'Turuncu', amber: 'Kehribar', yellow: 'Sarı', lime: 'Limon yeşili', green: 'Yeşil', teal: 'Camgöbeği yeşili', cyan: 'Camgöbeği', blue: 'Mavi', indigo: 'Çivit', purple: 'Mor', pink: 'Pembe', gray: 'Gri' },
  uk: { pick_date: 'Вибрати дату', prev_month: 'Попередній місяць', next_month: 'Наступний місяць', color_light: '{color}, світлий', color_dark: '{color}, темний', red: 'Червоний', orange: 'Помаранчевий', amber: 'Бурштиновий', yellow: 'Жовтий', lime: 'Лаймовий', green: 'Зелений', teal: 'Бірюзовий', cyan: 'Блакитний', blue: 'Синій', indigo: 'Індиго', purple: 'Фіолетовий', pink: 'Рожевий', gray: 'Сірий' },
  vi: { pick_date: 'Chọn ngày', prev_month: 'Tháng trước', next_month: 'Tháng sau', color_light: '{color} nhạt', color_dark: '{color} đậm', red: 'Đỏ', orange: 'Cam', amber: 'Hổ phách', yellow: 'Vàng', lime: 'Xanh chanh', green: 'Xanh lá', teal: 'Xanh mòng két', cyan: 'Xanh lơ', blue: 'Xanh dương', indigo: 'Chàm', purple: 'Tím', pink: 'Hồng', gray: 'Xám' },
  zh: { pick_date: '选择日期', prev_month: '上个月', next_month: '下个月', color_light: '浅{color}', color_dark: '深{color}', red: '红色', orange: '橙色', amber: '琥珀色', yellow: '黄色', lime: '青柠色', green: '绿色', teal: '蓝绿色', cyan: '青色', blue: '蓝色', indigo: '靛蓝色', purple: '紫色', pink: '粉色', gray: '灰色' },
  'zh-TW': { pick_date: '選擇日期', prev_month: '上個月', next_month: '下個月', color_light: '淺{color}', color_dark: '深{color}', red: '紅色', orange: '橙色', amber: '琥珀色', yellow: '黃色', lime: '萊姆色', green: '綠色', teal: '藍綠色', cyan: '青色', blue: '藍色', indigo: '靛藍色', purple: '紫色', pink: '粉紅色', gray: '灰色' },
};

export function kitExtraString(key: ExtraKey, vars: Record<string, string> = {}): string {
  return lookUp(KIT_EXTRA_STRINGS, kitLocale(), key, vars);
}
