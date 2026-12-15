// Places in Spain that postings name without the country. A small list, not a gazetteer: the metro areas of the three
// cities the members name, plus every province, autonomous community and large city. Names are normalised: lower
// case, no accents.
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');

const VALENCIA_AREA = ['valencia', 'valencian', 'gandia', 'aldaia', 'albuixech', 'burjassot', 'mislata', 'torrent', 'manises', 'quart de poblet', 'xirivella', 'chirivella', 'alboraya', 'alboraia', 'alfafar', 'sedavi', 'benetusser', 'massanassa', 'catarroja', 'silla', 'picassent', 'alaquas', 'alacuas', 'picanya', 'paiporta', 'godella', 'rocafort', 'moncada', 'montcada', 'betera', 'riba-roja', 'ribarroja', 'loriguilla', 'la pobla de vallbona', 'pobla de vallbona', 'lliria', 'puzol', 'pucol', 'sagunto', 'sagunt', 'puerto de sagunto', 'massamagrell', 'meliana', 'foios', 'albal', 'beniparrell', 'almussafes', 'sollana', 'alzira', 'carcaixent', 'cullera', 'sueca', 'quart de les valls', 'albalat dels sorells', 'museros', 'emperador', 'tavernes blanques', 'vinalesa', 'bonrepos', 'almassera', 'san antonio de benageber', 'eliana', "l'eliana", 'naquera', 'serra', 'chiva', 'cheste', 'bunol', 'requena', 'gandia', 'oliva', 'xativa', 'ontinyent', 'parque tecnologico de gandia'];
const MADRID_AREA = ['madrid', 'tres cantos', 'majadahonda', 'san fernando de henares', 'rivas-vaciamadrid', 'rivas', 'alcobendas', 'san sebastian de los reyes', 'las rozas', 'pozuelo de alarcon', 'pozuelo', 'boadilla del monte', 'getafe', 'leganes', 'alcorcon', 'mostoles', 'fuenlabrada', 'parla', 'coslada', 'torrejon de ardoz', 'alcala de henares', 'villaviciosa de odon', 'collado villalba', 'arganda del rey', 'colmenar viejo', 'aranjuez', 'valdemoro', 'pinto', 'el escorial', 'san lorenzo de el escorial', 'villanueva de la canada', 'hoyo de manzanares', 'algete', 'paracuellos de jarama', 'mejorada del campo', 'comunidad de madrid'];
const BARCELONA_AREA = ['barcelona', "l'hospitalet de llobregat", 'hospitalet de llobregat', 'badalona', 'sant cugat del valles', 'sant cugat', 'terrassa', 'sabadell', 'cornella de llobregat', 'cornella', 'el prat de llobregat', 'sant joan despi', 'esplugues de llobregat', 'sant boi de llobregat', 'castelldefels', 'viladecans', 'gava', 'mataro', 'granollers', 'rubi', 'cerdanyola del valles', 'santa coloma de gramenet', 'mollet del valles', 'sant just desvern', 'martorell', 'vilanova i la geltru', 'sitges', 'molins de rei', 'el masnou', 'montcada i reixac'];
const OTHER_SPAIN = ['spain', 'espana', 'espanya', 'alicante', 'alacant', 'elche', 'elx', 'castellon', 'castello', 'murcia', 'cartagena', 'sevilla', 'seville', 'malaga', 'cordoba', 'granada', 'almeria', 'huelva', 'cadiz', 'jerez', 'algeciras', 'marbella', 'jaen', 'zaragoza', 'huesca', 'teruel', 'bilbao', 'vitoria', 'gasteiz', 'san sebastian', 'donostia', 'pamplona', 'iruna', 'logrono', 'santander', 'oviedo', 'gijon', 'aviles', 'leon', 'burgos', 'valladolid', 'salamanca', 'segovia', 'avila', 'soria', 'palencia', 'zamora', 'toledo', 'talavera', 'ciudad real', 'cuenca', 'guadalajara', 'albacete', 'badajoz', 'caceres', 'merida', 'a coruna', 'la coruna', 'coruna', 'vigo', 'santiago de compostela', 'lugo', 'ourense', 'pontevedra', 'ferrol', 'girona', 'gerona', 'lleida', 'lerida', 'tarragona', 'reus', 'palma', 'palma de mallorca', 'mallorca', 'ibiza', 'eivissa', 'menorca', 'las palmas', 'santa cruz de tenerife', 'tenerife', 'gran canaria', 'benidorm', 'denia', 'torrevieja', 'orihuela', 'elda', 'alcoy', 'alcoi', 'villena', 'vila-real', 'villarreal', 'jijona', 'xixona', 'ibi', 'petrer', 'san vicente del raspeig', 'sant vicent del raspeig', 'comunidad valenciana', 'comunitat valenciana', 'andalucia', 'cataluna', 'catalunya', 'galicia', 'asturias', 'cantabria', 'pais vasco', 'euskadi', 'navarra', 'aragon', 'castilla y leon', 'castilla-la mancha', 'castilla la mancha', 'extremadura', 'region de murcia', 'la rioja', 'islas baleares', 'illes balears', 'canarias', 'islas canarias', 'ceuta', 'melilla'];

const words = (list) => new RegExp(`(?<![\\p{L}])(${list.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}])`, 'u');
const AREAS = { valencia: words(VALENCIA_AREA), madrid: words(MADRID_AREA), barcelona: words(BARCELONA_AREA) };
const SPAIN = words([...VALENCIA_AREA, ...MADRID_AREA, ...BARCELONA_AREA, ...OTHER_SPAIN]);
// "Valencia, Venezuela" or "Valencia, CA" are not Valencia, Spain.
const NOT_SPAIN = /(?<![\p{L}])(venezuela|carabobo|california|ca|usa|united states|philippines|filipinas|mexico|yucatan|argentina|nicaragua|colombia|chile|peru)(?![\p{L}])/u;

// A location may list several offices: "London, United Kingdom; Madrid, Spain". Each is judged on its own, and a
// foreign country only cancels the office it closes ("Valencia, Venezuela"), never the others.
const segments = (loc) => loc.split(/;|\||\s\/\s|\bor\b|\bo\b|\n/).map((s) => s.trim()).filter(Boolean);
const abroad = (seg) => { const parts = seg.split(/[,()]|\s[-–]\s/).map((s) => s.trim()).filter(Boolean); const rest = parts.slice(1); return rest.length > 0 && !rest.some((p) => /(?<![\p{L}])(spain|espana)(?![\p{L}])/u.test(p)) && rest.some((p) => NOT_SPAIN.test(p)); };

// Does this location name a place inside what the user wrote? "valencia" covers its metro area, "spain" all of Spain.
// Only the Spanish areas know about namesakes abroad; any other term is matched as a whole word, as the user wrote it.
export function placeIn(location, term) {
  const loc = norm(location); const t = norm(term).trim();
  if (!loc || !t) return false;
  const spanish = AREAS[t] || (t === 'spain' || t === 'espana' || t === 'espanya' ? SPAIN : null);
  if (spanish) return segments(loc).some((seg) => !abroad(seg) && spanish.test(seg));
  return new RegExp(`(?<![\\p{L}\\p{N}])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u').test(loc);
}
export const inValenciaArea = (location) => placeIn(location, 'valencia');
export const inSpain = (location) => placeIn(location, 'spain');

// the country a posting's location names, as an ISO code, for a question that asks about «the country in which you
// are applying» (Databricks Berlin, Amsterdam). Countries and their large cities only, not a gazetteer; every office
// of a list must name the same country, or none is said. Spain is read by inSpain, with its namesakes abroad.
const COUNTRY_PLACES = {
  PT: ['portugal', 'lisbon', 'lisboa', 'porto'], FR: ['france', 'paris', 'lyon', 'marseille', 'toulouse', 'lille', 'nantes', 'bordeaux', 'clichy', 'ile de france'],
  DE: ['germany', 'deutschland', 'berlin', 'munich', 'munchen', 'hamburg', 'frankfurt', 'cologne', 'koln', 'dusseldorf', 'stuttgart', 'deu'],
  IT: ['italy', 'italia', 'milan', 'milano', 'rome', 'roma', 'turin', 'torino', 'ita'], NL: ['netherlands', 'amsterdam', 'rotterdam', 'eindhoven', 'utrecht', 'the hague'],
  BE: ['belgium', 'brussels', 'bruxelles', 'antwerp', 'bel'], LU: ['luxembourg', 'lux'], IE: ['ireland', 'dublin', 'cork', 'irl'], AT: ['austria', 'vienna', 'wien'],
  DK: ['denmark', 'copenhagen'], SE: ['sweden', 'stockholm'], FI: ['finland', 'helsinki'], PL: ['poland', 'warsaw', 'krakow'], CZ: ['czech republic', 'czechia', 'prague'],
  HU: ['hungary', 'budapest'], RO: ['romania', 'bucharest'], GR: ['greece', 'athens'], UK: ['united kingdom', 'uk', 'england', 'scotland', 'london', 'manchester', 'edinburgh', 'gbr'],
  CH: ['switzerland', 'zurich', 'geneva', 'basel', 'lausanne', 'che'], NO: ['norway', 'oslo'], CA: ['canada', 'ontario', 'quebec', 'british columbia', 'alberta', 'toronto', 'vancouver', 'montreal', 'ottawa'],
  US: ['united states', 'united states of america', 'usa', 'new york', 'san francisco', 'south san francisco', 'seattle', 'boston', 'chicago', 'austin', 'los angeles', 'mountain view', 'bellevue', 'palo alto', 'santa clara', 'san diego', 'kirkland', 'california', 'washington'],
};
const COUNTRY_RES = Object.entries(COUNTRY_PLACES).map(([c, l]) => [c, words(l)]);
// «Dublin, OH», «Paris, TX», «Valencia, CA» are the US (a state in capitals after a comma, read on the raw text)
const US_STATE_RAW = /,\s*(AL|AK|AZ|AR|CA|CO|CT|DC|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY)\b/;
const RAW_SEGMENTS = (loc) => String(loc || '').split(/;|\||\s\/\s|\bor\b|\n/).map((s) => s.trim()).filter(Boolean);
export function countryOf(location) {
  const raw = RAW_SEGMENTS(location);
  if (!raw.length) return null;
  const each = raw.map((r) => {
    if (US_STATE_RAW.test(r)) return 'US';
    const s = norm(r);
    if (placeIn(s, 'spain')) return 'ES';
    const hit = COUNTRY_RES.filter(([, re]) => re.test(s)).map(([c]) => c);
    // a European city named together with the US («Paris, Texas, United States») is the US: two countries, none said
    return hit.length === 1 ? hit[0] : null;
  });
  return each.every((c) => c && c === each[0]) ? each[0] : null;
}
