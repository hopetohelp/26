/* ערכה אחידה: מסך ״שבת שלום״ / ״חג שמח״.
   האתר סגור לגולשים מכניסת השבת או החג ועד היציאה, ומוצג רק מסך ברכה עם שעת הפתיחה.
   הכל מחושב בדפדפן, בלי שירות חיצוני ובלי לשלוח דבר:
   - הלוח העברי: חישוב המולד והדחיות (כמו בכל לוח).
   - השקיעה וצאת הכוכבים: לפי מיקום השמש, לקו הרוחב והאורך של העיר של אזור הזמן במכשיר.
   - המיקום: רק אזור הזמן שהדפדפן מכיר (למשל Asia/Jerusalem). בלי בקשת מיקום ובלי עוגיות.
   - בארץ (ובכל מקרה שאזור הזמן לא ידוע): שעון ישראל ולוח ירושלים, יום טוב אחד.
     הדלקה 20 דקות לפני השקיעה. בחוץ לארץ: יום טוב שני, ומרווח ביטחון לפני ואחרי
     (אזור זמן אחד מכסה שטח גדול, והשקיעה בקצוות שלו שונה).

   התקנה: בתוך <head>, לפני כל סקריפט אחר ובלי async או defer:
     <script src="shabbat/shabbat.js"> ואחריו תגית הסגירה של script
   (אפשר גם להדביק את הקוד בתוך תגית script בדף. אין בו את רצף התווים שסוגר תגית script)
   הגדרות (לא חובה), על <html>:
     data-kit-shabbat-exit="8.5"   צאת השבת: מעלות מתחת לאופק (ברירת מחדל 8.5), או "72m" לדקות אחרי השקיעה
     data-kit-shabbat-candles="20" דקות ההדלקה לפני השקיעה (ברירת מחדל 20)
   תצוגה מקדימה של המסך: להוסיף לכתובת ?shabbat=preview (או ?shabbat=preview-chag).
   API לבדיקות ולאתרים: window.KitShabbat.check(ms, zone) */
(function () {
  'use strict';
  var G = typeof window !== 'undefined' ? window : globalThis;
  var HAS_DOM = typeof document !== 'undefined' && !!document.documentElement;
  var R = HAS_DOM ? document.documentElement : null, DAY = 864e5, RAD = Math.PI / 180;
  var CANDLE_MIN = 20, ABROAD_MARGIN = 30; // הדלקה 20 דקות לפני השקיעה (הכרעת בעלים 19.12.2026)
  var JERUSALEM = { lat: 31.778, lon: 35.235 };
  var IL = { 'Asia/Jerusalem': 1, 'Asia/Tel_Aviv': 1, 'Israel': 1, 'Asia/Hebron': 1, 'Asia/Gaza': 1 };
  /* אזור זמן -> קו רוחב, קו אורך (בעשיריות מעלה). נוצר ב-make-zones.py, לא עורכים ביד. */
  /* הלוגו HTH עם השורה "אנשים · נתונים · משמעות" (מ-brand/logo-inline.svg.html, נוצר ב-make-zones.py). */
  var LOGO = /*LOGO*/"<svg viewBox=\"0 0 292 187\" role=\"img\" aria-label=\"HTH · אנשים · נתונים · משמעות\" focusable=\"false\"><g transform=\"translate(46, 3)\"><path class=\"hth-l\" fill-rule=\"nonzero\" d=\"M19,18.000L26,18.000L31,23.000L31,121.000L26,126.000L19,126.000Z M78,28.958L66,28.958L66,28.958L66,23.000L71,18.000L78,18.000Z M78,126.000L71,126.000L66,121.000L66,48.958L66,48.958L78,48.958Z M122,18.000L129,18.000L134,23.000L134,121.000L129,126.000L122,126.000Z M181,126.000L174,126.000L169,121.000L169,23.000L174,18.000L181,18.000Z M25 73H72V84H25Z M128 73H175V84H128Z M93.5 37H106.5V122L102.5 126H97.5L93.5 122Z\"/><path class=\"hth-a\" d=\"M42,35.556L118,30.241L118,41.241L42,46.556Z M138,28.843L158,27.444L158,38.444L138,39.843Z\"/><\/g><g><path class=\"hth-l\" d=\"m 251.86903,159.871 q 0,-0.989 0.345,-1.495 0.368,-0.529 1.242,-0.966 l 1.564,-0.759 -3.611,-5.589 h 2.231 l 4.439,7.038 2.254,-1.081 v -5.957 h 1.886 v 5.129 q 0,0.989 -0.368,1.518 -0.345,0.506 -1.219,0.943 l -1.564,0.759 3.611,5.589 h -2.231 l -4.439,-7.038 -2.254,1.081 V 165 h -1.886 z m -9.08502,3.473 h 3.22 v -9.062 q 0,-0.345 -0.069,-0.621 -0.046,-0.299 -0.253,-0.506 -0.184,-0.207 -0.598,-0.322 -0.391,-0.115 -1.081,-0.115 h -1.058 v -1.656 h 1.196 q 1.104,0 1.817,0.207 0.736,0.184 1.15,0.598 0.437,0.391 0.598,0.989 0.184,0.575 0.184,1.357 V 165 h -5.106 z m -9.36101,1.932 q -1.932,0 -3.266,-0.483 -1.311,-0.506 -2.139,-1.518 -0.828,-1.035 -1.196,-2.576 -0.345,-1.541 -0.345,-3.657 v -5.98 h 1.886 v 6.509 h 4.14 v -6.509 h 1.863 v 6.256 q 0,0.828 -0.506,1.38 -0.483,0.529 -1.449,0.529 h -3.956 q 0.276,2.277 1.449,3.335 1.173,1.035 3.519,1.035 1.38,0 2.323,-0.345 0.966,-0.345 1.564,-1.081 0.621,-0.759 0.897,-1.909 0.276,-1.15 0.276,-2.76 v -6.44 h 1.886 v 5.98 q 0,2.116 -0.368,3.657 -0.345,1.541 -1.173,2.576 -0.828,1.012 -2.162,1.518 -1.311,0.483 -3.243,0.483 z m -12.35098,-14.214 h 1.886 v 7.682 h -1.886 z m -14.65099,0 h 6.394 q 2.231,0 3.358,1.173 1.15,1.173 1.15,3.404 V 165 h -10.902 z m 9.016,12.282 v -7.774 q 0,-1.541 -0.759,-2.185 -0.759,-0.667 -1.978,-0.667 h -4.393 v 10.626 z\"/><path class=\"hth-a\" d=\"m 195.19702,159.48 q -0.736,0 -1.081,-0.368 -0.322,-0.368 -0.322,-0.966 v -0.299 q 0,-0.598 0.322,-0.966 0.345,-0.368 1.081,-0.368 0.736,0 1.058,0.368 0.345,0.368 0.345,0.966 v 0.299 q 0,0.598 -0.345,0.966 -0.322,0.368 -1.058,0.368 z\"/><path class=\"hth-l\" d=\"m 178.98201,163.344 h 3.22 v -9.062 q 0,-0.345 -0.069,-0.621 -0.046,-0.299 -0.253,-0.506 -0.184,-0.207 -0.598,-0.322 -0.391,-0.115 -1.081,-0.115 h -1.058 v -1.656 h 1.196 q 1.104,0 1.817,0.207 0.736,0.184 1.15,0.598 0.437,0.391 0.598,0.989 0.184,0.575 0.184,1.357 V 165 h -5.106 z m -14.88103,0 h 2.208 l -0.391,-3.979 q -0.046,-0.46 -0.069,-0.897 -0.023,-0.437 -0.023,-0.828 0,-1.311 0.276,-2.277 0.299,-0.966 0.966,-1.771 l 0.644,-0.759 v -0.115 h -3.427 v -1.656 h 7.314 q 2.231,0 3.358,1.173 1.15,1.173 1.15,3.404 V 165 h -1.886 v -9.43 q 0,-1.541 -0.759,-2.185 -0.759,-0.667 -1.978,-0.667 h -2.852 l -0.207,0.414 q -0.437,0.851 -0.598,1.725 -0.161,0.874 -0.161,1.909 0,0.598 0.046,1.265 0.046,0.667 0.115,1.426 l 0.529,5.543 h -4.255 z m -5.28999,-12.282 h 1.886 V 165 h -1.886 z m -9.08501,12.282 h 3.22 v -9.062 q 0,-0.345 -0.069,-0.621 -0.046,-0.299 -0.253,-0.506 -0.184,-0.207 -0.598,-0.322 -0.391,-0.115 -1.081,-0.115 h -1.058 v -1.656 h 1.196 q 1.104,0 1.817,0.207 0.736,0.184 1.15,0.598 0.437,0.391 0.598,0.989 0.184,0.575 0.184,1.357 V 165 h -5.106 z m -4.64599,-12.282 h 1.886 v 7.682 h -1.886 z m -14.65099,0 h 6.394 q 2.231,0 3.358,1.173 1.15,1.173 1.15,3.404 V 165 h -10.902 z m 9.016,12.282 v -7.774 q 0,-1.541 -0.759,-2.185 -0.759,-0.667 -1.978,-0.667 h -4.393 v 10.626 z\"/><path class=\"hth-a\" d=\"m 119.205,159.48 q -0.736,0 -1.081,-0.368 -0.322,-0.368 -0.322,-0.966 v -0.299 q 0,-0.598 0.322,-0.966 0.345,-0.368 1.081,-0.368 0.736,0 1.058,0.368 0.345,0.368 0.345,0.966 v 0.299 q 0,0.598 -0.345,0.966 -0.322,0.368 -1.058,0.368 z\"/><path class=\"hth-l\" d=\"m 98.068011,154.65 -0.621,-3.588 h 1.886 l 0.391,2.415 h 0.115 q 0.482999,-1.173 1.471999,-1.932 0.989,-0.759 2.576,-0.759 0.92,0 1.679,0.299 0.782,0.299 1.334,0.943 0.575,0.621 0.874,1.61 0.322,0.966 0.322,2.323 V 165 h -5.957 v -1.656 h 4.071 v -6.969 q 0,-0.46 -0.046,-1.127 -0.046,-0.667 -0.345,-1.265 -0.276,-0.621 -0.897,-1.058 -0.621,-0.437 -1.748,-0.437 -1.081,0 -1.748,0.391 -0.644,0.391 -0.989,0.92 -0.345,0.529 -0.482999,1.081 -0.138,0.529 -0.184,0.805 l -1.61,9.315 h -1.886 z M 86.33799,165.276 q -1.932,0 -3.266,-0.483 -1.311,-0.506 -2.139,-1.518 -0.828,-1.035 -1.196,-2.576 -0.345,-1.541 -0.345,-3.657 v -5.98 h 1.886 v 6.509 h 4.14 v -6.509 h 1.863 v 6.256 q 0,0.828 -0.506,1.38 -0.483,0.529 -1.449,0.529 h -3.956 q 0.276,2.277 1.449,3.335 1.173,1.035 3.519,1.035 1.38,0 2.323,-0.345 0.966,-0.345 1.564,-1.081 0.621,-0.759 0.897,-1.909 0.276,-1.15 0.276,-2.76 v -6.44 h 1.886 v 5.98 q 0,2.116 -0.368,3.657 -0.345,1.541 -1.173,2.576 -0.828,1.012 -2.162,1.518 -1.311,0.483 -3.243,0.483 z m -20.607981,-10.626 -0.621,-3.588 h 1.886 l 0.391,2.415 h 0.115 q 0.483,-1.173 1.472,-1.932 0.989,-0.759 2.576,-0.759 0.92,0 1.679,0.299 0.782,0.299 1.334,0.943 0.575,0.621 0.874,1.61 0.322,0.966 0.322,2.323 V 165 h -5.957 v -1.656 h 4.071 v -6.969 q 0,-0.46 -0.046,-1.127 -0.046,-0.667 -0.345,-1.265 -0.276,-0.621 -0.897,-1.058 -0.621,-0.437 -1.748,-0.437 -1.081,0 -1.748,0.391 -0.644,0.391 -0.989,0.92 -0.345,0.529 -0.483,1.081 -0.138,0.529 -0.184,0.805 l -1.61,9.315 h -1.886 z m -15.847009,9.223 4.393,-0.69 -4.393,-12.121 h 2.024 l 2.783,7.682 1.357,4.002 q 1.656,-0.69 2.392,-2.369 0.759,-1.679 0.759,-4.393 v -4.922 h 1.863 v 4.692 q 0,2.116 -0.391,3.703 -0.368,1.564 -1.196,2.668 -0.805,1.104 -2.116,1.771 -1.288,0.667 -3.128,0.966 l -4.347,0.69 z m -4.807005,-12.811 h 1.886 V 165 h -1.886 z m -15.985021,12.282 h 2.208 l -0.391,-3.979 q -0.046,-0.46 -0.069,-0.897 -0.023,-0.437 -0.023,-0.828 0,-1.311 0.276,-2.277 0.299,-0.966 0.966,-1.771 l 0.644,-0.759 v -0.115 h -3.427 v -1.656 h 7.314 q 2.231,0 3.358,1.173 1.15,1.173 1.15,3.404 V 165 h -1.886 v -9.43 q 0,-1.541 -0.759,-2.185 -0.759,-0.667 -1.978,-0.667 h -2.852 l -0.207,0.414 q -0.437,0.851 -0.598,1.725 -0.161,0.874 -0.161,1.909 0,0.598 0.046,1.265 0.046,0.667 0.115,1.426 l 0.529,5.543 h -4.255 z\"/><\/g><\/svg>"/*END*/;
  var ZONES = /*ZONES*/{"Africa":"Abidjan:53,-40;Accra:56,-2;Addis_Ababa:90,387;Algiers:368,30;Asmara:153,389;Asmera:153,389;Bamako:126,-80;Bangui:44,186;Banjul:135,-166;Bissau:118,-156;Blantyre:-158,350;Brazzaville:-43,153;Bujumbura:-34,294;Cairo:300,312;Casablanca:336,-76;Ceuta:359,-53;Conakry:95,-137;Dakar:147,-174;Dar_es_Salaam:-68,393;Djibouti:116,432;Douala:40,97;El_Aaiun:272,-132;Freetown:85,-132;Gaborone:-246,259;Harare:-178,310;Johannesburg:-262,280;Juba:48,316;Kampala:3,324;Khartoum:156,325;Kigali:-20,301;Kinshasa:-43,153;Lagos:64,34;Libreville:4,94;Lome:61,12;Luanda:-88,132;Lubumbashi:-117,275;Lusaka:-154,283;Malabo:38,88;Maputo:-260,326;Maseru:-295,275;Mbabane:-263,311;Mogadishu:21,454;Monrovia:63,-108;Nairobi:-13,368;Ndjamena:121,150;Niamey:135,21;Nouakchott:181,-160;Ouagadougou:124,-15;Porto-Novo:65,26;Sao_Tome:3,67;Timbuktu:126,-80;Tripoli:329,132;Tunis:368,102;Windhoek:-226,171","America":"Adak:519,-1767;Anchorage:612,-1499;Anguilla:182,-631;Antigua:170,-618;Araguaina:-72,-482;Argentina/Buenos_Aires:-346,-584;Argentina/Catamarca:-285,-658;Argentina/ComodRivadavia:-285,-658;Argentina/Cordoba:-314,-642;Argentina/Jujuy:-242,-653;Argentina/La_Rioja:-294,-668;Argentina/Mendoza:-329,-688;Argentina/Rio_Gallegos:-516,-692;Argentina/Salta:-248,-654;Argentina/San_Juan:-315,-685;Argentina/San_Luis:-333,-664;Argentina/Tucuman:-268,-652;Argentina/Ushuaia:-548,-683;Aruba:125,-700;Asuncion:-253,-577;Atikokan:488,-916;Atka:519,-1767;Bahia:-130,-385;Bahia_Banderas:208,-1052;Barbados:131,-596;Belem:-14,-485;Belize:175,-882;Blanc-Sablon:514,-571;Boa_Vista:28,-607;Bogota:46,-741;Boise:436,-1162;Buenos_Aires:-346,-584;Cambridge_Bay:691,-1051;Campo_Grande:-204,-546;Cancun:211,-868;Caracas:105,-669;Catamarca:-285,-658;Cayenne:49,-523;Cayman:193,-814;Chicago:418,-876;Chihuahua:286,-1061;Ciudad_Juarez:317,-1065;Coral_Harbour:488,-916;Cordoba:-314,-642;Costa_Rica:99,-841;Coyhaique:-456,-721;Creston:491,-1165;Cuiaba:-156,-561;Curacao:122,-690;Danmarkshavn:768,-187;Dawson:641,-1394;Dawson_Creek:558,-1202;Denver:397,-1050;Detroit:423,-830;Dominica:153,-614;Edmonton:536,-1135;Eirunepe:-67,-699;El_Salvador:137,-892;Ensenada:325,-1170;Fort_Nelson:588,-1227;Fort_Wayne:398,-862;Fortaleza:-37,-385;Glace_Bay:462,-600;Godthab:642,-517;Goose_Bay:533,-604;Grand_Turk:215,-711;Grenada:120,-618;Guadeloupe:162,-615;Guatemala:146,-905;Guayaquil:-22,-798;Guyana:68,-582;Halifax:446,-636;Havana:231,-824;Hermosillo:291,-1110;Indiana/Indianapolis:398,-862;Indiana/Knox:413,-866;Indiana/Marengo:384,-863;Indiana/Petersburg:385,-873;Indiana/Tell_City:380,-868;Indiana/Vevay:387,-851;Indiana/Vincennes:387,-875;Indiana/Winamac:411,-866;Indianapolis:398,-862;Inuvik:683,-1337;Iqaluit:637,-685;Jamaica:180,-768;Jujuy:-242,-653;Juneau:583,-1344;Kentucky/Louisville:383,-858;Kentucky/Monticello:368,-848;Knox_IN:413,-866;Kralendijk:122,-683;La_Paz:-165,-682;Lima:-120,-770;Los_Angeles:341,-1182;Louisville:383,-858;Lower_Princes:181,-630;Maceio:-97,-357;Managua:122,-863;Manaus:-31,-600;Marigot:181,-631;Martinique:146,-611;Matamoros:258,-975;Mazatlan:232,-1064;Mendoza:-329,-688;Menominee:451,-876;Merida:210,-896;Metlakatla:551,-1316;Mexico_City:194,-992;Miquelon:470,-563;Moncton:461,-648;Monterrey:257,-1003;Montevideo:-349,-562;Montreal:436,-794;Montserrat:167,-622;Nassau:251,-774;New_York:407,-740;Nipigon:436,-794;Nome:645,-1654;Noronha:-38,-324;North_Dakota/Beulah:473,-1018;North_Dakota/Center:471,-1013;North_Dakota/New_Salem:468,-1014;Nuuk:642,-517;Ojinaga:296,-1044;Panama:90,-795;Pangnirtung:637,-685;Paramaribo:58,-552;Phoenix:334,-1121;Port-au-Prince:185,-723;Port_of_Spain:106,-615;Porto_Acre:-100,-678;Porto_Velho:-88,-639;Puerto_Rico:185,-661;Punta_Arenas:-532,-709;Rainy_River:499,-972;Rankin_Inlet:628,-921;Recife:-80,-349;Regina:504,-1046;Resolute:747,-948;Rio_Branco:-100,-678;Rosario:-314,-642;Santa_Isabel:325,-1170;Santarem:-24,-549;Santiago:-334,-707;Santo_Domingo:185,-699;Sao_Paulo:-235,-466;Scoresbysund:705,-220;Shiprock:397,-1050;Sitka:572,-1353;St_Barthelemy:179,-628;St_Johns:476,-527;St_Kitts:173,-627;St_Lucia:140,-610;St_Thomas:184,-649;St_Vincent:132,-612;Swift_Current:503,-1078;Tegucigalpa:141,-872;Thule:766,-688;Thunder_Bay:436,-794;Tijuana:325,-1170;Toronto:436,-794;Tortola:184,-646;Vancouver:493,-1231;Virgin:184,-649;Whitehorse:607,-1350;Winnipeg:499,-972;Yakutat:595,-1397;Yellowknife:536,-1135","Antarctica":"Casey:-663,1105;Davis:-686,780;DumontDUrville:-667,1400;Macquarie:-545,1590;Mawson:-676,629;McMurdo:-778,1666;Palmer:-648,-641;Rothera:-676,-681;South_Pole:-778,1666;Syowa:-690,396;Troll:-720,25;Vostok:-784,1069","Arctic":"Longyearbyen:780,160","Asia":"Aden:128,452;Almaty:432,770;Amman:320,359;Anadyr:648,1775;Aqtau:445,503;Aqtobe:503,572;Ashgabat:380,584;Ashkhabad:380,584;Atyrau:471,519;Baghdad:334,444;Bahrain:264,506;Baku:404,498;Bangkok:138,1005;Barnaul:534,838;Beirut:339,355;Bishkek:429,746;Brunei:49,1149;Calcutta:225,884;Chita:520,1135;Choibalsan:479,1069;Chongqing:312,1215;Chungking:312,1215;Colombo:69,798;Dacca:237,904;Damascus:335,363;Dhaka:237,904;Dili:-86,1256;Dubai:253,553;Dushanbe:386,688;Famagusta:351,340;Gaza:315,345;Harbin:312,1215;Hebron:315,351;Ho_Chi_Minh:108,1067;Hong_Kong:223,1142;Hovd:480,916;Irkutsk:523,1043;Istanbul:410,290;Jakarta:-62,1068;Jayapura:-25,1407;Jerusalem:318,352;Kabul:345,692;Kamchatka:530,1586;Karachi:249,670;Kashgar:438,876;Kathmandu:277,853;Katmandu:277,853;Khandyga:627,1356;Kolkata:225,884;Krasnoyarsk:560,928;Kuala_Lumpur:32,1017;Kuching:16,1103;Kuwait:293,480;Macao:222,1135;Macau:222,1135;Magadan:596,1508;Makassar:-51,1194;Manila:146,1210;Muscat:236,586;Nicosia:352,334;Novokuznetsk:538,871;Novosibirsk:550,829;Omsk:550,734;Oral:512,514;Phnom_Penh:116,1049;Pontianak:0,1093;Pyongyang:390,1258;Qatar:253,515;Qostanay:532,636;Qyzylorda:448,655;Rangoon:168,962;Riyadh:246,467;Saigon:108,1067;Sakhalin:470,1427;Samarkand:397,668;Seoul:376,1270;Shanghai:312,1215;Singapore:13,1038;Srednekolymsk:675,1537;Taipei:250,1215;Tashkent:413,693;Tbilisi:417,448;Tehran:357,514;Tel_Aviv:318,352;Thimbu:275,896;Thimphu:275,896;Tokyo:357,1397;Tomsk:565,850;Ujung_Pandang:-51,1194;Ulaanbaatar:479,1069;Ulan_Bator:479,1069;Urumqi:438,876;Ust-Nera:646,1432;Vientiane:180,1026;Vladivostok:432,1319;Yakutsk:620,1297;Yangon:168,962;Yekaterinburg:568,606;Yerevan:402,445","Atlantic":"Azores:377,-257;Bermuda:323,-648;Canary:281,-154;Cape_Verde:149,-235;Faeroe:620,-68;Faroe:620,-68;Jan_Mayen:599,108;Madeira:326,-169;Reykjavik:642,-218;South_Georgia:-543,-365;St_Helena:-159,-57;Stanley:-517,-578","Australia":"ACT:-339,1512;Adelaide:-349,1386;Brisbane:-275,1530;Broken_Hill:-320,1414;Canberra:-339,1512;Currie:-429,1473;Darwin:-125,1308;Eucla:-317,1289;Hobart:-429,1473;LHI:-316,1591;Lindeman:-203,1490;Lord_Howe:-316,1591;Melbourne:-378,1450;NSW:-339,1512;North:-125,1308;Perth:-320,1158;Queensland:-275,1530;South:-349,1386;Sydney:-339,1512;Tasmania:-429,1473;Victoria:-378,1450;West:-320,1158;Yancowinna:-320,1414","Brazil":"Acre:-100,-678;DeNoronha:-38,-324;East:-235,-466;West:-31,-600","Canada":"Atlantic:446,-636;Central:499,-972;Eastern:436,-794;Mountain:536,-1135;Newfoundland:476,-527;Pacific:493,-1231;Saskatchewan:504,-1046;Yukon:607,-1350","Chile":"Continental:-334,-707;EasterIsland:-272,-1094","Europe":"Amsterdam:524,49;Andorra:425,15;Astrakhan:464,480;Athens:380,237;Belfast:515,-1;Belgrade:448,205;Berlin:525,134;Bratislava:482,171;Brussels:508,43;Bucharest:444,261;Budapest:475,191;Busingen:477,87;Chisinau:470,288;Copenhagen:557,126;Dublin:533,-62;Gibraltar:361,-54;Guernsey:495,-25;Helsinki:602,250;Isle_of_Man:542,-45;Istanbul:410,290;Jersey:492,-21;Kaliningrad:547,205;Kiev:504,305;Kirov:586,496;Kyiv:504,305;Lisbon:387,-91;Ljubljana:460,145;London:515,-1;Luxembourg:496,62;Madrid:404,-37;Malta:359,145;Mariehamn:601,200;Minsk:539,276;Monaco:437,74;Moscow:558,376;Nicosia:352,334;Oslo:599,108;Paris:489,23;Podgorica:424,193;Prague:501,144;Riga:570,241;Rome:419,125;Samara:532,502;San_Marino:439,125;Sarajevo:439,184;Saratov:516,460;Simferopol:450,341;Skopje:420,214;Sofia:427,233;Stockholm:593,180;Tallinn:594,248;Tirane:413,198;Tiraspol:470,288;Ulyanovsk:543,484;Uzhgorod:504,305;Vaduz:472,95;Vatican:419,125;Vienna:482,163;Vilnius:547,253;Volgograd:487,444;Warsaw:522,210;Zagreb:458,160;Zaporozhye:504,305;Zurich:474,85","Indian":"Antananarivo:-189,475;Chagos:-73,724;Christmas:-104,1057;Cocos:-122,969;Comoro:-117,433;Kerguelen:-494,702;Mahe:-47,555;Maldives:42,735;Mauritius:-202,575;Mayotte:-128,452;Reunion:-209,555","Mexico":"BajaNorte:325,-1170;BajaSur:232,-1064;General:194,-992","Pacific":"Apia:-138,-1717;Auckland:-369,1748;Bougainville:-62,1556;Chatham:-440,-1766;Chuuk:74,1518;Easter:-272,-1094;Efate:-177,1684;Enderbury:-28,-1717;Fakaofo:-94,-1712;Fiji:-181,1784;Funafuti:-85,1792;Galapagos:-9,-896;Gambier:-231,-1350;Guadalcanal:-95,1602;Guam:135,1448;Honolulu:213,-1579;Johnston:213,-1579;Kanton:-28,-1717;Kiritimati:19,-1573;Kosrae:53,1630;Kwajalein:91,1673;Majuro:72,1712;Marquesas:-90,-1395;Midway:282,-1774;Nauru:-5,1669;Niue:-190,-1699;Norfolk:-290,1680;Noumea:-223,1664;Pago_Pago:-143,-1707;Palau:73,1345;Pitcairn:-251,-1301;Pohnpei:70,1582;Ponape:70,1582;Port_Moresby:-95,1472;Rarotonga:-212,-1598;Saipan:152,1458;Samoa:-143,-1707;Tahiti:-175,-1496;Tarawa:14,1730;Tongatapu:-211,-1752;Truk:74,1518;Wake:193,1666;Wallis:-133,-1762;Yap:74,1518","US":"Alaska:612,-1499;Aleutian:519,-1767;Arizona:334,-1121;Central:418,-876;East-Indiana:398,-862;Eastern:407,-740;Hawaii:213,-1579;Indiana-Starke:413,-866;Michigan:423,-830;Mountain:397,-1050;Pacific:341,-1182;Samoa:-143,-1707"}/*END*/;

  var OPTS = {}; // בשרת: KitShabbat.configure({ exit: '8.5', candles: 40 })
  function attr(n) { var v = R ? R.getAttribute('data-kit-shabbat-' + n) : null; if (v == null) v = OPTS[n]; return v == null ? '' : String(v).trim(); }

  /* ---------- לוח עברי ---------- */
  function elapsed(y) { // ימים מבריאת העולם עד ראש השנה y, עם דחיית לא אד״ו ומולד זקן
    var m = Math.floor((235 * y - 234) / 19), p = 12084 + 13753 * m, d = 29 * m + Math.floor(p / 25920);
    return (3 * (d + 1)) % 7 < 3 ? d + 1 : d;
  }
  function newYear(y) { // ראש השנה y כמספר יום רציף (יום 1 = 1 בינואר שנה 1)
    var a = elapsed(y - 1), b = elapsed(y), c = elapsed(y + 1);
    return -1373427 + b + (c - b === 356 ? 2 : (b - a === 382 ? 1 : 0));
  }
  function gLeap(y) { return y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0); }
  function rdFromGreg(y, m, d) {
    var y1 = y - 1;
    return 365 * y1 + Math.floor(y1 / 4) - Math.floor(y1 / 100) + Math.floor(y1 / 400) +
      Math.floor((367 * m - 362) / 12) + (m <= 2 ? 0 : (gLeap(y) ? -1 : -2)) + d;
  }
  var RD_1970 = 719163;
  function rdToUtc(rd) { return (rd - RD_1970) * DAY; }

  /* ימים טובים שבהם האתר סגור. בחו״ל גם יום טוב שני. */
  function yomTov(rd, israel) {
    var gy = new Date(rdToUtc(rd)).getUTCFullYear(), hy = gy + 3761;
    while (newYear(hy) > rd) hy--;
    while (newYear(hy + 1) <= rd) hy++;
    var ny = newYear(hy), p = newYear(hy + 1) - 163; // ט״ו בניסן של אותה שנה
    var days = [
      [ny, 'rh', 'ראש השנה'], [ny + 1, 'rh', 'ראש השנה'], [ny + 9, 'yk', 'יום הכיפורים'],
      [ny + 14, 'chag', 'סוכות'], [ny + 21, 'chag', israel ? 'שמיני עצרת ושמחת תורה' : 'שמיני עצרת'],
      [p, 'chag', 'פסח'], [p + 6, 'chag', 'שביעי של פסח'], [p + 50, 'chag', 'שבועות']
    ];
    if (!israel) days.push([ny + 15, 'chag', 'סוכות'], [ny + 22, 'chag', 'שמחת תורה'],
      [p + 1, 'chag', 'פסח'], [p + 7, 'chag', 'אחרון של פסח'], [p + 51, 'chag', 'שבועות']);
    for (var i = 0; i < days.length; i++) if (days[i][0] === rd) return { kind: days[i][1], name: days[i][2] };
    return null;
  }
  function holy(rd, israel) {
    var sh = ((rd % 7) + 7) % 7 === 6, yt = yomTov(rd, israel);
    return sh || yt ? { shabbat: sh, yomtov: yt } : null;
  }

  /* ---------- שעון ואזור זמן ---------- */
  var fmtCache = {};
  function parts(ms, tz) {
    var f = fmtCache[tz] || (fmtCache[tz] = new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric'
    }));
    var o = {}, a = f.formatToParts(new Date(ms));
    for (var i = 0; i < a.length; i++) o[a[i].type] = +a[i].value;
    if (o.hour === 24) o.hour = 0;
    return o;
  }
  function offset(ms, tz) { var p = parts(ms, tz); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Math.floor(ms / 6e4) * 6e4; }
  function zoneOk(tz) { try { parts(0, tz); return true; } catch (e) { return false; } }
  function lookup(tz) {
    var i = tz.indexOf('/'); if (i < 0) return null;
    var list = ZONES[tz.slice(0, i)], city = tz.slice(i + 1) + ':';
    if (!list) return null;
    var k = (';' + list).indexOf(';' + city); if (k < 0) return null;
    var v = list.slice(k + city.length).split(';')[0].split(',');
    return { lat: v[0] / 10, lon: v[1] / 10 };
  }
  function place(tz) {
    if (!tz) try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { tz = ''; }
    if (IL[tz] && zoneOk(tz)) return { tz: tz, israel: true, lat: JERUSALEM.lat, lon: JERUSALEM.lon, known: true };
    var c = tz && lookup(tz);
    if (c && zoneOk(tz)) return { tz: tz, israel: false, lat: c.lat, lon: c.lon, known: true };
    return { tz: 'Asia/Jerusalem', israel: true, lat: JERUSALEM.lat, lon: JERUSALEM.lon, known: false };
  }

  /* ---------- השמש ---------- */
  // הרגע אחרי הצהריים שבו השמש יורדת לגובה h (במעלות; שקיעה -0.833). NaN כשהשמש לא יורדת לשם.
  function sunDown(ms, lat, lon, h) {
    var lw = -lon * RAD, phi = lat * RAD, d = ms / DAY + 2440587.5 - 2451545;
    var n = Math.round(d - 0.0009 - lw / (2 * Math.PI));
    var ds = 0.0009 + lw / (2 * Math.PI) + n;
    var M = RAD * (357.5291 + 0.98560028 * ds);
    var L = M + RAD * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M)) + RAD * 102.9372 + Math.PI;
    var dec = Math.asin(Math.sin(RAD * 23.4397) * Math.sin(L));
    var cw = (Math.sin(h * RAD) - Math.sin(phi) * Math.sin(dec)) / (Math.cos(phi) * Math.cos(dec));
    if (cw < -1 || cw > 1) return NaN;
    var J = 2451545 + 0.0009 + (Math.acos(cw) + lw) / (2 * Math.PI) + n + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * L);
    return (J - 2440587.5) * DAY;
  }
  function noon(rd, tz) { var g = rdToUtc(rd) + 12 * 36e5; return g - offset(g, tz); }

  function settings(pl) {
    var exit = attr('exit') || '8.5', candles = parseFloat(attr('candles'));
    return {
      candles: isFinite(candles) ? candles : CANDLE_MIN,
      exitMin: /m$/.test(exit) ? parseFloat(exit) : 0,
      exitDeg: /m$/.test(exit) ? 0 : (parseFloat(exit) || 8.5),
      margin: pl.israel ? 0 : ABROAD_MARGIN
    };
  }
  // החלון של יום קדוש אחד (יום אזרחי rd): מההדלקה בערב שלפניו ועד צאת הכוכבים בסופו.
  function windowOf(rd, pl, st) {
    var n0 = noon(rd - 1, pl.tz), n1 = noon(rd, pl.tz);
    var set0 = sunDown(n0, pl.lat, pl.lon, -0.833), set1 = sunDown(n1, pl.lat, pl.lon, -0.833);
    var start = isNaN(set0) ? n0 + 6 * 36e5 : set0 - st.candles * 6e4;
    var end = st.exitMin ? set1 + st.exitMin * 6e4 : sunDown(n1, pl.lat, pl.lon, -st.exitDeg);
    if (isNaN(end)) end = isNaN(set1) ? n1 + 8 * 36e5 : set1 + 72 * 6e4;
    return { start: start - st.margin * 6e4, end: end + st.margin * 6e4 };
  }

  /* האם האתר סגור ברגע ms. מחזיר גם עד מתי, ומה מברכים. */
  function check(ms, tz) {
    if (ms == null) ms = Date.now();
    var pl = place(tz), st = settings(pl), p = parts(ms, pl.tz), today = rdFromGreg(p.year, p.month, p.day);
    for (var rd = today - 1; rd <= today + 1; rd++) {
      var h = holy(rd, pl.israel); if (!h) continue;
      var w = windowOf(rd, pl, st);
      if (ms < w.start || ms >= w.end) continue;
      var info = { shabbat: false, yomtov: null, kinds: {} }, last = rd, end = w.end;
      for (var r = rd; ; r++) {
        var hr = holy(r, pl.israel); if (!hr) break;
        if (r > rd) end = windowOf(r, pl, st).end;
        last = r;
        if (hr.shabbat) info.shabbat = true;
        if (hr.yomtov) { info.yomtov = info.yomtov || hr.yomtov; info.kinds[hr.yomtov.kind] = 1; }
      }
      var lh = holy(last, pl.israel);
      return { closed: true, until: end, place: pl, shabbat: info.shabbat, yomtov: info.yomtov, kinds: info.kinds,
        endsWith: lh.shabbat && lh.yomtov ? 'both' : (lh.shabbat ? 'shabbat' : 'chag') };
    }
    var next = null;
    for (rd = today; rd <= today + 2 && next == null; rd++) if (holy(rd, pl.israel)) next = windowOf(rd, pl, st).start;
    return { closed: false, next: next, place: pl };
  }

  /* ---------- המסך ---------- */
  function greeting(s) {
    var k = s.kinds, chag = k.yk ? 'גמר חתימה טובה' : (k.rh ? 'שנה טובה' : (k.chag ? 'חג שמח' : ''));
    if (s.shabbat && chag) return 'שבת שלום ו' + chag;
    return s.shabbat ? 'שבת שלום' : chag;
  }
  function closedIn(s) {
    if (s.yomtov && s.yomtov.kind === 'yk' && !s.shabbat) return 'ביום הכיפורים';
    if (s.shabbat && s.yomtov) return 'בשבת ובחג';
    return s.shabbat ? 'בשבת' : 'בחג';
  }
  function hhmm(ms, tz) { var p = parts(ms, tz); return (p.hour < 10 ? '0' : '') + p.hour + ':' + (p.minute < 10 ? '0' : '') + p.minute; }
  function reopenText(s, now) {
    // מעגלים למעלה לדקה הבאה, כדי שהשעה המוצגת לא תהיה מוקדמת מהפתיחה בפועל
    var t = Math.ceil(s.until / 6e4) * 6e4, tz = s.place.tz;
    var p = parts(t, tz), q = parts(now, tz);
    var motzei = s.endsWith === 'both' ? 'במוצאי שבת וחג' : (s.endsWith === 'shabbat' ? 'במוצאי שבת' : 'במוצאי החג');
    var same = p.year === q.year && p.month === q.month && p.day === q.day;
    var day = same ? '' : ' ' + p.day + '.' + p.month;
    return { text: motzei + day + ', בשעה ' + hhmm(t, tz), iso: new Date(t).toISOString() };
  }
  /* המסך בגופנים ובצבעים של האתר: יורש את הגופן ואת צבע הטקסט מ-body, והרקע של body נשאר גלוי.
     אתר יכול לכוון במשתנים: --kit-shabbat-bg, --kit-shabbat-ink, --kit-shabbat-accent,
     --kit-shabbat-muted, --kit-shabbat-font, --kit-shabbat-title-font. */
  var CSS = 'html[data-kit-shabbat-closed] body>*:not(#kitShabbat){display:none!important}' +
    '#kitShabbat{min-height:100vh;min-height:100dvh;display:flex;align-items:center;justify-content:center;box-sizing:border-box;' +
    'padding:32px 16px;margin:0;background:var(--kit-shabbat-bg,transparent);color:var(--kit-shabbat-ink,inherit);' +
    'font-family:var(--kit-shabbat-font,inherit);text-align:center;line-height:1.6}' +
    '#kitShabbat .kit-shabbat-box{max-width:520px}' +
    '#kitShabbat .kit-shabbat-candles{display:block;margin:0 auto 12px;width:72px;height:72px;color:var(--kit-shabbat-accent,var(--accent,currentColor))}' +
    '#kitShabbat h1{font-size:2.2em;margin:0 0 12px;color:inherit;font-family:var(--kit-shabbat-title-font,inherit)}' +
    '#kitShabbat p{margin:0 0 10px;font-size:1.1em}' +
    '#kitShabbat .kit-shabbat-note{font-size:.95em;color:var(--kit-shabbat-muted,var(--muted,inherit))}' +
    '#kitShabbat .kit-shabbat-logo{margin-top:28px}#kitShabbat .kit-shabbat-logo svg{width:140px;height:auto;display:inline-block}' +
    '#kitShabbat .hth-l{fill:var(--kit-shabbat-logo,currentColor)}#kitShabbat .hth-a{fill:var(--kit-shabbat-accent,var(--accent,currentColor))}' +
    '#kitShabbat:focus{outline:none}';
  var CANDLES = '<svg class="kit-shabbat-candles" viewBox="0 0 64 64" aria-hidden="true" focusable="false" fill="currentColor">' +
    '<path d="M20 10c3 4 3 7 0 9-3-2-3-5 0-9zM44 10c3 4 3 7 0 9-3-2-3-5 0-9z"/>' +
    '<rect x="16" y="22" width="8" height="30" rx="2"/><rect x="40" y="22" width="8" height="30" rx="2"/>' +
    '<rect x="10" y="52" width="44" height="5" rx="2.5"/></svg>';

  /* הסגנון נכנס דרך CSSOM, כדי שיעבוד גם באתר עם Content-Security-Policy שחוסם תגית style. */
  function addCss(css) {
    try {
      if (window.CSSStyleSheet && 'adoptedStyleSheets' in document) {
        var sh = new CSSStyleSheet(); sh.replaceSync(css);
        document.adoptedStyleSheets = document.adoptedStyleSheets.concat([sh]); return;
      }
    } catch (e) {}
    var st = document.createElement('style'); st.setAttribute('data-kit-shabbat', ''); st.textContent = css; (document.head || R).appendChild(st);
  }
  /* גיבוי: אם הסגנון נחסם, מסתירים את שאר הדף ישירות (גם זה CSSOM, שמותר תחת CSP). */
  function hideRest(el) {
    var kids = document.body.children;
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i]; if (k === el || k.hasAttribute('data-kit-shabbat-hid')) continue;
      if (window.getComputedStyle && getComputedStyle(k).display !== 'none') {
        k.setAttribute('data-kit-shabbat-hid', k.style.display || ''); k.style.setProperty('display', 'none', 'important');
      }
    }
  }
  function showRest() {
    var hid = document.querySelectorAll('[data-kit-shabbat-hid]');
    for (var i = 0; i < hid.length; i++) { hid[i].style.display = hid[i].getAttribute('data-kit-shabbat-hid'); hid[i].removeAttribute('data-kit-shabbat-hid'); }
  }
  var shown = null, timer = null, title = null, want = null, titleWatch = null;
  /* הכותרת בלשונית: תמיד הברכה, גם כשקוד האתר משנה אותה אחר כך */
  function setTitle(t) {
    want = t;
    if (document.title !== t) document.title = t;
    if (!titleWatch && window.MutationObserver && document.head) {
      titleWatch = new MutationObserver(function () { if (want && document.title !== want) document.title = want; });
      titleWatch.observe(document.head, { childList: true, subtree: true, characterData: true });
    }
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function render(s, now) {
    var g = greeting(s), r = reopenText(s, now);
    var note = s.place.known && !s.place.israel
      ? 'השעה לפי השעון במכשיר שלכם, עם מרווח ביטחון של חצי שעה.'
      : 'השעה לפי שעון ישראל ולוח ירושלים.';
    return '<div class="kit-shabbat-box">' + CANDLES + '<h1>' + esc(g) + '</h1>' +
      '<p>האתר סגור ' + closedIn(s) + '. נשמח לראותכם שוב ' + esc(r.text.replace(/, בשעה .*/, '')) +
      ', בשעה <time datetime="' + r.iso + '">' + esc(r.text.replace(/.*בשעה /, '')) + '</time>.</p>' +
      '<p class="kit-shabbat-note">' + note + '</p><div class="kit-shabbat-logo">' + LOGO + '</div></div>';
  }
  function show(s, now) {
    var key = s.until + '|' + greeting(s);
    R.setAttribute('data-kit-shabbat-closed', '');
    if (title == null) title = document.title;
    setTitle(greeting(s));
    function put() {
      var b = document.body; if (!b) return;
      var el = document.getElementById('kitShabbat');
      if (!el) {
        el = document.createElement('main'); el.id = 'kitShabbat'; el.setAttribute('tabindex', '-1');
        el.setAttribute('lang', 'he'); el.setAttribute('dir', 'rtl'); b.insertBefore(el, b.firstChild);
      }
      if (shown !== key) {
        el.innerHTML = render(s, now);

        shown = key;
        hideRest(el);
        try { el.focus({ preventScroll: true }); } catch (e) {}
      }
    }
    if (document.body) put(); else document.addEventListener('DOMContentLoaded', put);
    if (!document.head) document.addEventListener('DOMContentLoaded', function () { if (want) setTitle(want); });
  }
  function hide() {
    if (!R.hasAttribute('data-kit-shabbat-closed')) return;
    R.removeAttribute('data-kit-shabbat-closed');
    var el = document.getElementById('kitShabbat'); if (el) el.parentNode.removeChild(el);
    showRest();
    want = null; if (titleWatch) { titleWatch.disconnect(); titleWatch = null; }
    if (title != null) document.title = title;
    shown = null;
  }
  function preview() {
    var m = /[?&]shabbat=(preview(-chag)?)/.exec(location.search || ''); if (!m) return null;
    var now = Date.now(), pl = place();
    return m[2] ? { closed: true, until: now + 3 * 36e5, place: pl, shabbat: false, yomtov: { kind: 'chag', name: 'חג' }, kinds: { chag: 1 }, endsWith: 'chag' }
      : { closed: true, until: now + 3 * 36e5, place: pl, shabbat: true, yomtov: null, kinds: {}, endsWith: 'shabbat' };
  }
  function tick() {
    var now = Date.now(), s;
    try { s = preview() || check(now); } catch (e) { return; }
    if (s.closed) show(s, now); else hide();
  }

  /* דף שלם למסך, לשרת (Worker): מחזירים אותו בשבת במקום הדף, עם סטטוס 503.
     תגית הסגנון מפוצלת במחרוזת, כדי שכלי שמחפש את תגית הסגנון של הדף המארח לא יתבלבל. */
  function page(s, now) {
    if (now == null) now = Date.now();
    return '<!doctype html><html lang="he" dir="rtl" data-kit-shabbat-closed><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">' +
      '<title>' + esc(greeting(s)) + '</title><' + 'style>:root{color-scheme:light dark}body{margin:0;background:#fff;color:#1a1a1a;font-family:system-ui,"Segoe UI",Arial,sans-serif}' +
      '@media(prefers-color-scheme:dark){body{background:#11111c;color:#f3f1ec}}' +
      CSS + '</' + 'style></head><body><main id="kitShabbat">' + render(s, now) + '</main></body></html>';
  }
  function reopen(s, now) { return reopenText(s, now == null ? Date.now() : now).text; }

  G.KitShabbat = { check: check, holy: holy, newYear: newYear, rdFromGreg: rdFromGreg, sunDown: sunDown, place: place,
    greeting: greeting, reopen: reopen, page: page, tick: tick, configure: function (o) { OPTS = o || {}; } };
  if (!HAS_DOM) return;
  addCss(CSS);
  tick();
  timer = setInterval(tick, 30000); // בודק כל חצי דקה: נסגר בכניסה ונפתח ביציאה גם בדף שנשאר פתוח
  document.addEventListener('visibilitychange', function () { if (!document.hidden) tick(); });
})();
