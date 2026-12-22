export interface TimezoneEntry {
  id: string;
  city: string;
  cityEn?: string;
  country: string;
  countryEn?: string;
  zone: string;
  coordinates?: readonly [longitude: number, latitude: number];
  aliases?: readonly string[];
}

export interface WorldCity extends TimezoneEntry {
  coordinates: readonly [longitude: number, latitude: number];
}

export const WORLD_CITIES: readonly WorldCity[] = [
  { id: "seoul", city: "서울", country: "대한민국", zone: "Asia/Seoul", coordinates: [126.978, 37.5665] },
  { id: "tokyo", city: "도쿄", country: "일본", zone: "Asia/Tokyo", coordinates: [139.6917, 35.6895] },
  { id: "beijing", city: "베이징", country: "중국", zone: "Asia/Shanghai", coordinates: [116.4074, 39.9042] },
  { id: "hong-kong", city: "홍콩", country: "홍콩", zone: "Asia/Hong_Kong", coordinates: [114.1694, 22.3193] },
  { id: "taipei", city: "타이베이", country: "대만", zone: "Asia/Taipei", coordinates: [121.5654, 25.033] },
  { id: "manila", city: "마닐라", country: "필리핀", zone: "Asia/Manila", coordinates: [120.9842, 14.5995] },
  { id: "singapore", city: "싱가포르", country: "싱가포르", zone: "Asia/Singapore", coordinates: [103.8198, 1.3521] },
  { id: "bangkok", city: "방콕", country: "태국", zone: "Asia/Bangkok", coordinates: [100.5018, 13.7563] },
  { id: "jakarta", city: "자카르타", country: "인도네시아", zone: "Asia/Jakarta", coordinates: [106.8456, -6.2088] },
  { id: "new-delhi", city: "뉴델리", country: "인도", zone: "Asia/Kolkata", coordinates: [77.209, 28.6139] },
  { id: "dubai", city: "두바이", country: "아랍에미리트", zone: "Asia/Dubai", coordinates: [55.2708, 25.2048] },
  { id: "istanbul", city: "이스탄불", country: "튀르키예", zone: "Europe/Istanbul", coordinates: [28.9784, 41.0082] },

  { id: "london", city: "런던", country: "영국", zone: "Europe/London", coordinates: [-0.1276, 51.5072] },
  { id: "paris", city: "파리", country: "프랑스", zone: "Europe/Paris", coordinates: [2.3522, 48.8566] },
  { id: "berlin", city: "베를린", country: "독일", zone: "Europe/Berlin", coordinates: [13.405, 52.52] },
  { id: "amsterdam", city: "암스테르담", country: "네덜란드", zone: "Europe/Amsterdam", coordinates: [4.9041, 52.3676] },
  { id: "madrid", city: "마드리드", country: "스페인", zone: "Europe/Madrid", coordinates: [-3.7038, 40.4168] },
  { id: "rome", city: "로마", country: "이탈리아", zone: "Europe/Rome", coordinates: [12.4964, 41.9028] },
  { id: "warsaw", city: "바르샤바", country: "폴란드", zone: "Europe/Warsaw", coordinates: [21.0122, 52.2297] },
  { id: "stockholm", city: "스톡홀름", country: "스웨덴", zone: "Europe/Stockholm", coordinates: [18.0686, 59.3293] },
  { id: "athens", city: "아테네", country: "그리스", zone: "Europe/Athens", coordinates: [23.7275, 37.9838] },
  { id: "moscow", city: "모스크바", country: "러시아", zone: "Europe/Moscow", coordinates: [37.6173, 55.7558] },

  { id: "new-york", city: "뉴욕", country: "미국", zone: "America/New_York", coordinates: [-74.006, 40.7128] },
  { id: "los-angeles", city: "로스앤젤레스", country: "미국", zone: "America/Los_Angeles", coordinates: [-118.2437, 34.0522] },
  { id: "chicago", city: "시카고", country: "미국", zone: "America/Chicago", coordinates: [-87.6298, 41.8781] },
  { id: "toronto", city: "토론토", country: "캐나다", zone: "America/Toronto", coordinates: [-79.3832, 43.6532] },
  { id: "vancouver", city: "밴쿠버", country: "캐나다", zone: "America/Vancouver", coordinates: [-123.1207, 49.2827] },
  { id: "mexico-city", city: "멕시코시티", country: "멕시코", zone: "America/Mexico_City", coordinates: [-99.1332, 19.4326] },
  { id: "bogota", city: "보고타", country: "콜롬비아", zone: "America/Bogota", coordinates: [-74.0721, 4.711] },
  { id: "lima", city: "리마", country: "페루", zone: "America/Lima", coordinates: [-77.0428, -12.0464] },
  { id: "sao-paulo", city: "상파울루", country: "브라질", zone: "America/Sao_Paulo", coordinates: [-46.6333, -23.5505] },
  { id: "buenos-aires", city: "부에노스아이레스", country: "아르헨티나", zone: "America/Argentina/Buenos_Aires", coordinates: [-58.3816, -34.6037] },
  { id: "santiago", city: "산티아고", country: "칠레", zone: "America/Santiago", coordinates: [-70.6693, -33.4489] },

  { id: "sydney", city: "시드니", country: "호주", zone: "Australia/Sydney", coordinates: [151.2093, -33.8688] },
  { id: "melbourne", city: "멜버른", country: "호주", zone: "Australia/Melbourne", coordinates: [144.9631, -37.8136] },
  { id: "perth", city: "퍼스", country: "호주", zone: "Australia/Perth", coordinates: [115.8605, -31.9505] },
  { id: "auckland", city: "오클랜드", country: "뉴질랜드", zone: "Pacific/Auckland", coordinates: [174.7633, -36.8485] },
  { id: "honolulu", city: "호놀룰루", country: "미국", zone: "Pacific/Honolulu", coordinates: [-157.8583, 21.3069] },

  { id: "cairo", city: "카이로", country: "이집트", zone: "Africa/Cairo", coordinates: [31.2357, 30.0444] },
  { id: "casablanca", city: "카사블랑카", country: "모로코", zone: "Africa/Casablanca", coordinates: [-7.5898, 33.5731] },
  { id: "lagos", city: "라고스", country: "나이지리아", zone: "Africa/Lagos", coordinates: [3.3792, 6.5244] },
  { id: "nairobi", city: "나이로비", country: "케냐", zone: "Africa/Nairobi", coordinates: [36.8219, -1.2921] },
  { id: "johannesburg", city: "요하네스버그", country: "남아프리카공화국", zone: "Africa/Johannesburg", coordinates: [28.0473, -26.2041] },
  { id: "cape-town", city: "케이프타운", country: "남아프리카공화국", zone: "Africa/Johannesburg", coordinates: [18.4241, -33.9249] },
] as const;

export const CITY_BY_ID = new Map(WORLD_CITIES.map((city) => [city.id, city]));

export const UTC_ENTRY: TimezoneEntry = {
  id: "utc",
  city: "협정 세계시",
  cityEn: "Coordinated Universal Time",
  country: "국제 표준",
  countryEn: "International",
  zone: "UTC",
  aliases: ["GMT", "UTC", "UTC+0", "GMT+0", "Z"],
};

export const EXTENDED_BUSINESS_CITIES: readonly TimezoneEntry[] = [
  UTC_ENTRY,
  { id: "san-francisco", city: "샌프란시스코", cityEn: "San Francisco", country: "미국", countryEn: "United States", zone: "America/Los_Angeles", coordinates: [-122.4194, 37.7749], aliases: ["실리콘밸리", "Silicon Valley", "SF", "Bay Area", "PST", "PDT"] },
  { id: "seattle", city: "시애틀", cityEn: "Seattle", country: "미국", countryEn: "United States", zone: "America/Los_Angeles", coordinates: [-122.3321, 47.6062], aliases: ["SEA"] },
  { id: "austin", city: "오스틴", cityEn: "Austin", country: "미국", countryEn: "United States", zone: "America/Chicago", coordinates: [-97.7431, 30.2672], aliases: ["ATX"] },
  { id: "atlanta", city: "애틀랜타", cityEn: "Atlanta", country: "미국", countryEn: "United States", zone: "America/New_York", coordinates: [-84.388, 33.749], aliases: ["ATL"] },
  { id: "boston", city: "보스턴", cityEn: "Boston", country: "미국", countryEn: "United States", zone: "America/New_York", coordinates: [-71.0589, 42.3601], aliases: ["BOS"] },
  { id: "miami", city: "마이애미", cityEn: "Miami", country: "미국", countryEn: "United States", zone: "America/New_York", coordinates: [-80.1918, 25.7617], aliases: ["MIA"] },
  { id: "dallas", city: "댈러스", cityEn: "Dallas", country: "미국", countryEn: "United States", zone: "America/Chicago", coordinates: [-96.797, 32.7767], aliases: ["DFW", "DAL"] },
  { id: "houston", city: "휴스턴", cityEn: "Houston", country: "미국", countryEn: "United States", zone: "America/Chicago", coordinates: [-95.3698, 29.7604], aliases: ["HOU", "IAH"] },
  { id: "denver", city: "덴버", cityEn: "Denver", country: "미국", countryEn: "United States", zone: "America/Denver", coordinates: [-104.9903, 39.7392], aliases: ["DEN", "MST", "MDT"] },
  { id: "washington-dc", city: "워싱턴 D.C.", cityEn: "Washington D.C.", country: "미국", countryEn: "United States", zone: "America/New_York", coordinates: [-77.0369, 38.9072], aliases: ["워싱턴", "Washington", "DC", "EST", "EDT"] },
  { id: "phoenix", city: "피닉스", cityEn: "Phoenix", country: "미국", countryEn: "United States", zone: "America/Phoenix", coordinates: [-112.074, 33.4484], aliases: ["PHX"] },
  { id: "montreal", city: "몬트리올", cityEn: "Montreal", country: "캐나다", countryEn: "Canada", zone: "America/Toronto", coordinates: [-73.5673, 45.5017], aliases: ["MTL", "YUL"] },
  { id: "calgary", city: "캘거리", cityEn: "Calgary", country: "캐나다", countryEn: "Canada", zone: "America/Edmonton", coordinates: [-114.0719, 51.0447], aliases: ["YYC"] },
  { id: "panama-city", city: "파나마시티", cityEn: "Panama City", country: "파나마", countryEn: "Panama", zone: "America/Panama", coordinates: [-79.5199, 8.9824], aliases: ["파나마", "PTY"] },
  { id: "san-jose", city: "산호세(코스타리카)", cityEn: "San José", country: "코스타리카", countryEn: "Costa Rica", zone: "America/Costa_Rica", coordinates: [-84.0907, 9.9281], aliases: ["산호세 코스타리카", "SJO"] },
  { id: "monterrey", city: "몬테레이", cityEn: "Monterrey", country: "멕시코", countryEn: "Mexico", zone: "America/Monterrey", coordinates: [-100.3161, 25.6866], aliases: ["MTY"] },
  { id: "montevideo", city: "몬테비데오", cityEn: "Montevideo", country: "우루과이", countryEn: "Uruguay", zone: "America/Montevideo", coordinates: [-56.1645, -34.9011], aliases: ["MVD"] },

  { id: "frankfurt", city: "프랑크푸르트", cityEn: "Frankfurt", country: "독일", countryEn: "Germany", zone: "Europe/Berlin", coordinates: [8.6821, 50.1109], aliases: ["FRA", "CET", "CEST"] },
  { id: "munich", city: "뮌헨", cityEn: "Munich", country: "독일", countryEn: "Germany", zone: "Europe/Berlin", coordinates: [11.582, 48.1351], aliases: ["MUC", "München"] },
  { id: "zurich", city: "취리히", cityEn: "Zurich", country: "스위스", countryEn: "Switzerland", zone: "Europe/Zurich", coordinates: [8.5417, 47.3769], aliases: ["ZRH", "Zürich"] },
  { id: "geneva", city: "제네바", cityEn: "Geneva", country: "스위스", countryEn: "Switzerland", zone: "Europe/Zurich", coordinates: [6.1432, 46.2044], aliases: ["GVA", "Genève"] },
  { id: "brussels", city: "브뤼셀", cityEn: "Brussels", country: "벨기에", countryEn: "Belgium", zone: "Europe/Brussels", coordinates: [4.3517, 50.8503], aliases: ["BRU", "Bruxelles"] },
  { id: "vienna", city: "빈", cityEn: "Vienna", country: "오스트리아", countryEn: "Austria", zone: "Europe/Vienna", coordinates: [16.3738, 48.2082], aliases: ["VIE", "Wien"] },
  { id: "prague", city: "프라하", cityEn: "Prague", country: "체코", countryEn: "Czechia", zone: "Europe/Prague", coordinates: [14.4378, 50.0755], aliases: ["PRG", "Praha"] },
  { id: "dublin", city: "더블린", cityEn: "Dublin", country: "아일랜드", countryEn: "Ireland", zone: "Europe/Dublin", coordinates: [-6.2603, 53.3498], aliases: ["DUB"] },
  { id: "lisbon", city: "리스본", cityEn: "Lisbon", country: "포르투갈", countryEn: "Portugal", zone: "Europe/Lisbon", coordinates: [-9.1393, 38.7223], aliases: ["LIS", "WET", "WEST"] },
  { id: "milan", city: "밀라노", cityEn: "Milan", country: "이탈리아", countryEn: "Italy", zone: "Europe/Rome", coordinates: [9.19, 45.4642], aliases: ["MXP", "Milano"] },
  { id: "barcelona", city: "바르셀로나", cityEn: "Barcelona", country: "스페인", countryEn: "Spain", zone: "Europe/Madrid", coordinates: [2.1734, 41.3851], aliases: ["BCN"] },
  { id: "copenhagen", city: "코펜하겐", cityEn: "Copenhagen", country: "덴마크", countryEn: "Denmark", zone: "Europe/Copenhagen", coordinates: [12.5683, 55.6761], aliases: ["CPH", "København"] },
  { id: "oslo", city: "오슬로", cityEn: "Oslo", country: "노르웨이", countryEn: "Norway", zone: "Europe/Oslo", coordinates: [10.7522, 59.9139], aliases: ["OSL"] },
  { id: "helsinki", city: "헬싱키", cityEn: "Helsinki", country: "핀란드", countryEn: "Finland", zone: "Europe/Helsinki", coordinates: [24.9384, 60.1699], aliases: ["HEL", "EET", "EEST"] },
  { id: "budapest", city: "부다페스트", cityEn: "Budapest", country: "헝가리", countryEn: "Hungary", zone: "Europe/Budapest", coordinates: [19.0402, 47.4979], aliases: ["BUD"] },
  { id: "bucharest", city: "부쿠레슈티", cityEn: "Bucharest", country: "루마니아", countryEn: "Romania", zone: "Europe/Bucharest", coordinates: [26.1025, 44.4268], aliases: ["OTP", "București"] },

  { id: "ho-chi-minh", city: "호치민", cityEn: "Ho Chi Minh City", country: "베트남", countryEn: "Vietnam", zone: "Asia/Ho_Chi_Minh", coordinates: [106.6297, 10.8231], aliases: ["호치민시", "사이공", "Saigon", "SGN"] },
  { id: "hanoi", city: "하노이", cityEn: "Hanoi", country: "베트남", countryEn: "Vietnam", zone: "Asia/Ho_Chi_Minh", coordinates: [105.8342, 21.0278], aliases: ["HAN"] },
  { id: "kuala-lumpur", city: "쿠알라룸푸르", cityEn: "Kuala Lumpur", country: "말레이시아", countryEn: "Malaysia", zone: "Asia/Kuala_Lumpur", coordinates: [101.6869, 3.139], aliases: ["KL", "KUL"] },
  { id: "bengaluru", city: "벵갈루루", cityEn: "Bengaluru", country: "인도", countryEn: "India", zone: "Asia/Kolkata", coordinates: [77.5946, 12.9716], aliases: ["방갈로르", "Bangalore", "BLR"] },
  { id: "mumbai", city: "뭄바이", cityEn: "Mumbai", country: "인도", countryEn: "India", zone: "Asia/Kolkata", coordinates: [72.8777, 19.076], aliases: ["Bombay", "BOM"] },
  { id: "hyderabad", city: "하이데라바드", cityEn: "Hyderabad", country: "인도", countryEn: "India", zone: "Asia/Kolkata", coordinates: [78.4867, 17.385], aliases: ["HYD"] },
  { id: "chennai", city: "첸나이", cityEn: "Chennai", country: "인도", countryEn: "India", zone: "Asia/Kolkata", coordinates: [80.2707, 13.0827], aliases: ["Madras", "MAA"] },
  { id: "shanghai", city: "상하이", cityEn: "Shanghai", country: "중국", countryEn: "China", zone: "Asia/Shanghai", coordinates: [121.4737, 31.2304], aliases: ["SHA", "PVG", "CST"] },
  { id: "shenzhen", city: "선전", cityEn: "Shenzhen", country: "중국", countryEn: "China", zone: "Asia/Shanghai", coordinates: [114.0579, 22.5431], aliases: ["SZX"] },
  { id: "guangzhou", city: "광저우", cityEn: "Guangzhou", country: "중국", countryEn: "China", zone: "Asia/Shanghai", coordinates: [113.2644, 23.1291], aliases: ["CAN", "Canton"] },
  { id: "hangzhou", city: "항저우", cityEn: "Hangzhou", country: "중국", countryEn: "China", zone: "Asia/Shanghai", coordinates: [120.1551, 30.2741], aliases: ["HGH"] },
  { id: "chengdu", city: "청두", cityEn: "Chengdu", country: "중국", countryEn: "China", zone: "Asia/Shanghai", coordinates: [104.0665, 30.5728], aliases: ["CTU", "TFU"] },
  { id: "busan", city: "부산", cityEn: "Busan", country: "대한민국", countryEn: "South Korea", zone: "Asia/Seoul", coordinates: [129.0756, 35.1796], aliases: ["PUS", "KST"] },
  { id: "osaka", city: "오사카", cityEn: "Osaka", country: "일본", countryEn: "Japan", zone: "Asia/Tokyo", coordinates: [135.5023, 34.6937], aliases: ["OSA", "KIX", "JST"] },
  { id: "fukuoka", city: "후쿠오카", cityEn: "Fukuoka", country: "일본", countryEn: "Japan", zone: "Asia/Tokyo", coordinates: [130.4017, 33.5902], aliases: ["FUK"] },
  { id: "nagoya", city: "나고야", cityEn: "Nagoya", country: "일본", countryEn: "Japan", zone: "Asia/Tokyo", coordinates: [136.9066, 35.1815], aliases: ["NGO"] },
  { id: "kaohsiung", city: "가오슝", cityEn: "Kaohsiung", country: "대만", countryEn: "Taiwan", zone: "Asia/Taipei", coordinates: [120.3014, 22.6273], aliases: ["KHH"] },
  { id: "cebu", city: "세부", cityEn: "Cebu", country: "필리핀", countryEn: "Philippines", zone: "Asia/Manila", coordinates: [123.8854, 10.3157], aliases: ["CEB"] },
  { id: "phnom-penh", city: "프놈펜", cityEn: "Phnom Penh", country: "캄보디아", countryEn: "Cambodia", zone: "Asia/Phnom_Penh", coordinates: [104.9282, 11.5564], aliases: ["PNH"] },
  { id: "yangon", city: "양곤", cityEn: "Yangon", country: "미얀마", countryEn: "Myanmar", zone: "Asia/Yangon", coordinates: [96.1951, 16.8661], aliases: ["RGN"] },
  { id: "riyadh", city: "리야드", cityEn: "Riyadh", country: "사우디아라비아", countryEn: "Saudi Arabia", zone: "Asia/Riyadh", coordinates: [46.6753, 24.7136], aliases: ["RUH"] },
  { id: "doha", city: "도하", cityEn: "Doha", country: "카타르", countryEn: "Qatar", zone: "Asia/Qatar", coordinates: [51.531, 25.2854], aliases: ["DOH"] },
  { id: "abu-dhabi", city: "아부다비", cityEn: "Abu Dhabi", country: "아랍에미리트", countryEn: "United Arab Emirates", zone: "Asia/Dubai", coordinates: [54.3773, 24.4539], aliases: ["AUH"] },
  { id: "tel-aviv", city: "텔아비브", cityEn: "Tel Aviv", country: "이스라엘", countryEn: "Israel", zone: "Asia/Jerusalem", coordinates: [34.7818, 32.0853], aliases: ["TLV", "Tel Aviv-Yafo"] },
  { id: "kuwait-city", city: "쿠웨이트시티", cityEn: "Kuwait City", country: "쿠웨이트", countryEn: "Kuwait", zone: "Asia/Kuwait", coordinates: [47.9774, 29.3759], aliases: ["쿠웨이트", "KWI"] },
  { id: "muscat", city: "무스카트", cityEn: "Muscat", country: "오만", countryEn: "Oman", zone: "Asia/Muscat", coordinates: [58.4059, 23.588], aliases: ["MCT"] },
  { id: "almaty", city: "알마티", cityEn: "Almaty", country: "카자흐스탄", countryEn: "Kazakhstan", zone: "Asia/Almaty", coordinates: [76.886, 43.222], aliases: ["ALA"] },
  { id: "tashkent", city: "타슈켄트", cityEn: "Tashkent", country: "우즈베키스탄", countryEn: "Uzbekistan", zone: "Asia/Tashkent", coordinates: [69.2401, 41.2995], aliases: ["TAS"] },
  { id: "brisbane", city: "브리즈번", cityEn: "Brisbane", country: "호주", countryEn: "Australia", zone: "Australia/Brisbane", coordinates: [153.0251, -27.4698], aliases: ["BNE", "AEST"] },
  { id: "adelaide", city: "애들레이드", cityEn: "Adelaide", country: "호주", countryEn: "Australia", zone: "Australia/Adelaide", coordinates: [138.6007, -34.9285], aliases: ["ADL", "ACST"] },
  { id: "wellington", city: "웰링턴", cityEn: "Wellington", country: "뉴질랜드", countryEn: "New Zealand", zone: "Pacific/Auckland", coordinates: [174.7762, -41.2865], aliases: ["WLG", "NZST"] },
];

export const ALL_CITIES: readonly TimezoneEntry[] = [...WORLD_CITIES, ...EXTENDED_BUSINESS_CITIES];
export const ENTRY_BY_ID = new Map(ALL_CITIES.map((entry) => [entry.id, entry]));

const ENGLISH_CITY_NAMES: Record<string, string> = {
  seoul: "Seoul", tokyo: "Tokyo", beijing: "Beijing", "hong-kong": "Hong Kong", taipei: "Taipei", manila: "Manila", singapore: "Singapore", bangkok: "Bangkok", jakarta: "Jakarta", "new-delhi": "New Delhi", dubai: "Dubai", istanbul: "Istanbul",
  london: "London", paris: "Paris", berlin: "Berlin", amsterdam: "Amsterdam", madrid: "Madrid", rome: "Rome", warsaw: "Warsaw", stockholm: "Stockholm", athens: "Athens", moscow: "Moscow",
  "new-york": "New York", "los-angeles": "Los Angeles", chicago: "Chicago", toronto: "Toronto", vancouver: "Vancouver", "mexico-city": "Mexico City", bogota: "Bogotá", lima: "Lima", "sao-paulo": "São Paulo", "buenos-aires": "Buenos Aires", santiago: "Santiago",
  sydney: "Sydney", melbourne: "Melbourne", perth: "Perth", auckland: "Auckland", honolulu: "Honolulu", cairo: "Cairo", casablanca: "Casablanca", lagos: "Lagos", nairobi: "Nairobi", johannesburg: "Johannesburg", "cape-town": "Cape Town",
};

const ENGLISH_COUNTRY_NAMES: Record<string, string> = {
  seoul: "South Korea", tokyo: "Japan", beijing: "China", "hong-kong": "Hong Kong", taipei: "Taiwan", manila: "Philippines", singapore: "Singapore", bangkok: "Thailand", jakarta: "Indonesia", "new-delhi": "India", dubai: "United Arab Emirates", istanbul: "Türkiye",
  london: "United Kingdom", paris: "France", berlin: "Germany", amsterdam: "Netherlands", madrid: "Spain", rome: "Italy", warsaw: "Poland", stockholm: "Sweden", athens: "Greece", moscow: "Russia",
  "new-york": "United States", "los-angeles": "United States", chicago: "United States", toronto: "Canada", vancouver: "Canada", "mexico-city": "Mexico", bogota: "Colombia", lima: "Peru", "sao-paulo": "Brazil", "buenos-aires": "Argentina", santiago: "Chile",
  sydney: "Australia", melbourne: "Australia", perth: "Australia", auckland: "New Zealand", honolulu: "United States", cairo: "Egypt", casablanca: "Morocco", lagos: "Nigeria", nairobi: "Kenya", johannesburg: "South Africa", "cape-town": "South Africa",
};

const FALLBACK_IANA_ZONES: readonly string[] = [
  "Africa/Accra", "Africa/Addis_Ababa", "Africa/Algiers", "Africa/Dar_es_Salaam", "Africa/Kampala", "Africa/Khartoum", "Africa/Maputo", "Africa/Ndjamena",
  "America/Anchorage", "America/Asuncion", "America/Caracas", "America/Guatemala", "America/Halifax", "America/Havana", "America/Indiana/Indianapolis", "America/Jamaica",
  "America/La_Paz", "America/Managua", "America/Mazatlan", "America/New_York", "America/Nome", "America/St_Johns", "America/Tijuana", "America/Toronto",
  "Asia/Baghdad", "Asia/Baku", "Asia/Bangkok", "Asia/Colombo", "Asia/Dhaka", "Asia/Dushanbe", "Asia/Kabul", "Asia/Karachi", "Asia/Kathmandu", "Asia/Khandyga",
  "Asia/Manila", "Asia/Novosibirsk", "Asia/Pyongyang", "Asia/Saigon", "Asia/Shanghai", "Asia/Singapore", "Asia/Tehran", "Asia/Tokyo", "Asia/Ulaanbaatar", "Asia/Vladivostok",
  "Atlantic/Azores", "Atlantic/Reykjavik", "Australia/Darwin", "Australia/Hobart", "Europe/Belfast", "Europe/Belgrade", "Europe/Bratislava", "Europe/Bucharest",
  "Europe/Budapest", "Europe/Ljubljana", "Europe/London", "Europe/Luxembourg", "Europe/Riga", "Europe/Sofia", "Europe/Tallinn", "Europe/Vilnius",
  "Etc/GMT+5", "Etc/GMT-3", "Indian/Maldives", "Indian/Mauritius", "Pacific/Fiji", "Pacific/Guam", "Pacific/Noumea", "Pacific/Port_Moresby", "Pacific/Tahiti", "UTC",
];

const supportedIanaZones = (() => {
  const supportedValuesOf = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
  const native = typeof supportedValuesOf === "function" ? supportedValuesOf("timeZone") : [];
  return [...new Set([...native, ...FALLBACK_IANA_ZONES])].sort();
})();

const validZoneCache = new Map<string, boolean>();

export function isValidTimeZone(zone: string): boolean {
  const cached = validZoneCache.get(zone);
  if (cached !== undefined) return cached;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    validZoneCache.set(zone, true);
    return true;
  } catch {
    validZoneCache.set(zone, false);
    return false;
  }
}

export function cityName(entry: TimezoneEntry, language: "ko" | "en") {
  return language === "en" ? entry.cityEn ?? ENGLISH_CITY_NAMES[entry.id] ?? entry.city : entry.city;
}

export function countryName(entry: TimezoneEntry, language: "ko" | "en") {
  return language === "en" ? entry.countryEn ?? ENGLISH_COUNTRY_NAMES[entry.id] ?? entry.country : entry.country;
}

function toIanaEntry(zone: string): TimezoneEntry | undefined {
  if (!isValidTimeZone(zone)) return undefined;
  const segments = zone.split("/");
  const label = segments[segments.length - 1].replaceAll("_", " ");
  return {
    id: `iana:${zone}`,
    city: label,
    cityEn: label,
    country: segments[0],
    countryEn: segments[0],
    zone,
  };
}

export function resolveTimezoneEntry(id: string): TimezoneEntry | undefined {
  const normalized = id.trim();
  if (!normalized) return undefined;
  const curated = ENTRY_BY_ID.get(normalized);
  if (curated) return curated;
  if (normalized.toLowerCase() === "utc" || normalized.toLowerCase() === "iana:utc") return UTC_ENTRY;
  const zone = normalized.startsWith("iana:") ? normalized.slice(5) : normalized;
  if (zone === "UTC") return UTC_ENTRY;
  return toIanaEntry(zone);
}

// Aliases for the 44 default pins live here so WORLD_CITIES stays byte-identical.
const DEFAULT_PIN_ALIASES: Record<string, readonly string[]> = {
  seoul: ["KST"],
  tokyo: ["JST"],
  london: ["GMT", "BST"],
  "new-york": ["NYC", "EST", "EDT"],
  "los-angeles": ["LA", "PST", "PDT"],
};

function searchableText(entry: TimezoneEntry, language: "ko" | "en") {
  return [
    entry.id, entry.id.replaceAll("-", " "), entry.zone, entry.zone.replaceAll("_", " "),
    entry.city, entry.cityEn ?? ENGLISH_CITY_NAMES[entry.id],
    entry.country, entry.countryEn ?? ENGLISH_COUNTRY_NAMES[entry.id],
    ...(entry.aliases ?? []),
    ...(DEFAULT_PIN_ALIASES[entry.id] ?? []),
    cityName(entry, language), countryName(entry, language),
  ].filter(Boolean).join(" ").toLocaleLowerCase();
}

export function searchTimezones(query: string, language: "ko" | "en", limit = 8): readonly TimezoneEntry[] {
  const normalized = query.trim().toLocaleLowerCase().replaceAll(/[-_\s]+/g, " ");
  if (!normalized) return [];
  const compact = normalized.replaceAll(" ", "");
  const results: TimezoneEntry[] = [];
  for (const entry of ALL_CITIES) {
    const haystack = searchableText(entry, language);
    if (haystack.includes(normalized) || haystack.replaceAll(/[-_\s]+/g, "").includes(compact)) results.push(entry);
    if (results.length >= limit) return results;
  }
  const curatedZones = new Set(ALL_CITIES.map((entry) => entry.zone));
  for (const zone of supportedIanaZones) {
    if (curatedZones.has(zone) || zone === "UTC") continue;
    const haystack = zone.toLocaleLowerCase();
    if (haystack.includes(normalized) || haystack.replaceAll(/[-_]+/g, "").includes(compact)) {
      const entry = toIanaEntry(zone);
      if (entry) results.push(entry);
      if (results.length >= limit) break;
    }
  }
  return results;
}
