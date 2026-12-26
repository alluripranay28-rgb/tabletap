/**
 * What the guest app says, in the three languages it offers.
 *
 * WHY A TABLE AND NOT A LIBRARY
 *
 * This is one screen's worth of copy with no plurals that inflect, no
 * gendered agreement and no date formatting beyond what Intl already does.
 * A full i18n framework would add a build step, a loader and a runtime to
 * solve problems this app does not have. The shape below gives the one
 * thing that actually matters: every string is declared in all three
 * languages at once, so a missing translation is a TypeScript error rather
 * than an English sentence appearing in the middle of a Telugu menu.
 *
 * WHAT IS *NOT* HERE, AND WHY
 *
 * The restaurant's own words — dish names, descriptions, the welcome
 * message, category names — are not in this file and are not machine
 * translated. Two reasons:
 *
 *   1. They belong to the restaurant. "Butter Chicken" is what the dish is
 *      called; a guess at a Telugu rendering would be this product putting
 *      words in a restaurant's mouth on its own menu.
 *   2. Translating a menu badly is worse than not translating it. A guest
 *      who cannot tell what they are ordering is a complaint, and in the
 *      case of a diet or an allergy, a serious one.
 *
 * Instead, 0052 gives those columns a translations field, so a restaurant
 * can supply its own and this app shows them when they exist. Until then a
 * dish keeps the name the restaurant typed, inside an interface that is
 * otherwise entirely in the guest's language. That is the honest division:
 * we translate our words, they translate theirs.
 */

export const GUEST_LOCALES = [
  { code: 'en', label: 'English', native: 'English' },
  { code: 'te', label: 'Telugu', native: 'తెలుగు' },
  { code: 'hi', label: 'Hindi', native: 'हिन्दी' },
] as const;

export type GuestLocale = (typeof GUEST_LOCALES)[number]['code'];

export function isGuestLocale(value: unknown): value is GuestLocale {
  return value === 'en' || value === 'te' || value === 'hi';
}

type Phrase = { en: string; te: string; hi: string };

const STRINGS = {
  // --- choosing a language -------------------------------------------
  chooseLanguage: {
    en: 'Choose your language',
    te: 'మీ భాష ఎంచుకోండి',
    hi: 'अपनी भाषा चुनें',
  },
  language: { en: 'Language', te: 'భాష', hi: 'भाषा' },
  table: { en: 'Table', te: 'టేబుల్', hi: 'टेबल' },

  // --- the menu --------------------------------------------------------
  searchMenu: { en: 'Search the menu', te: 'మెనూలో వెతకండి', hi: 'मेन्यू में खोजें' },
  vegOnly: { en: 'Veg only', te: 'శాకాహారం మాత్రమే', hi: 'केवल शाकाहारी' },
  vegetarian: { en: 'Vegetarian', te: 'శాకాహారం', hi: 'शाकाहारी' },
  nonVegetarian: { en: 'Non-vegetarian', te: 'మాంసాహారం', hi: 'मांसाहारी' },
  bestseller: { en: 'Bestseller', te: 'బాగా అమ్ముడయ్యేది', hi: 'सबसे ज़्यादा बिकने वाला' },
  // The menu's category strip. 'allDishes' rather than 'all' because the
  // Telugu and Hindi for a bare "all" reads as a quantity, not as a tab.
  menuSections: { en: 'Menu sections', te: 'మెనూ విభాగాలు', hi: 'मेन्यू के हिस्से' },
  allDishes: { en: 'All', te: 'అన్నీ', hi: 'सभी' },
  bestsellers: { en: 'Bestsellers', te: 'బాగా అమ్ముడయ్యేవి', hi: 'सबसे ज़्यादा बिकने वाले' },
  recommended: { en: 'Recommended', te: 'సిఫార్సు చేసినవి', hi: 'सुझाए गए' },
  offers: { en: 'Offers', te: 'తగ్గింపులు', hi: 'छूट' },
  soldOut: { en: 'Sold out', te: 'అయిపోయింది', hi: 'ख़त्म हो गया' },
  unavailable: { en: 'Unavailable', te: 'అందుబాటులో లేదు', hi: 'उपलब्ध नहीं' },
  add: { en: 'Add', te: 'చేర్చు', hi: 'जोड़ें' },
  nothingMatches: {
    en: 'Nothing matches that search.',
    te: 'ఆ వెతుకులాటకు ఏదీ దొరకలేదు.',
    hi: 'उस खोज से कुछ नहीं मिला।',
  },
  oneMore: { en: 'One more', te: 'ఇంకొకటి', hi: 'एक और' },
  oneFewer: { en: 'One fewer', te: 'ఒకటి తగ్గించు', hi: 'एक कम' },
  minutes: { en: 'min', te: 'నిమిషాలు', hi: 'मिनट' },

  // --- the cart bar ------------------------------------------------------
  reviewOrder: { en: 'Review order', te: 'ఆర్డర్ చూసుకోండి', hi: 'ऑर्डर देखें' },
  connecting: { en: 'Connecting…', te: 'కలుపుతోంది…', hi: 'जुड़ रहा है…' },
  item: { en: 'item', te: 'వస్తువు', hi: 'वस्तु' },
  items: { en: 'items', te: 'వస్తువులు', hi: 'वस्तुएँ' },
  taxesIncluded: { en: 'taxes included', te: 'పన్నులు కలిపి', hi: 'कर सहित' },
  taxesExtra: { en: 'taxes extra', te: 'పన్నులు అదనం', hi: 'कर अतिरिक्त' },

  // --- the review sheet -------------------------------------------------
  reviewYourOrder: { en: 'Review your order', te: 'మీ ఆర్డర్ చూసుకోండి', hi: 'अपना ऑर्डर देखें' },
  back: { en: 'Back', te: 'వెనక్కి', hi: 'वापस' },
  each: { en: 'each', te: 'ఒక్కొక్కటి', hi: 'प्रत्येक' },
  kitchenNote: {
    en: 'Anything the kitchen should know?',
    te: 'వంటగదికి ఏమైనా చెప్పాలా?',
    hi: 'रसोई को कुछ बताना है?',
  },
  kitchenNotePlaceholder: {
    en: 'Less spicy, no onion…',
    te: 'తక్కువ కారం, ఉల్లిపాయ వద్దు…',
    hi: 'कम मिर्च, प्याज़ नहीं…',
  },
  total: { en: 'Total', te: 'మొత్తం', hi: 'कुल' },
  taxesIncludedSentence: {
    en: 'Taxes included. Pay at the end of your meal.',
    te: 'పన్నులు కలిపే ఉన్నాయి. భోజనం అయ్యాక చెల్లించండి.',
    hi: 'कर शामिल हैं। भोजन के बाद भुगतान करें।',
  },
  taxesAddedSentence: {
    en: 'Taxes added on the bill. Pay at the end of your meal.',
    te: 'పన్నులు బిల్లులో కలుపుతారు. భోజనం అయ్యాక చెల్లించండి.',
    hi: 'कर बिल में जोड़े जाएँगे। भोजन के बाद भुगतान करें।',
  },
  placeOrder: { en: 'Place order', te: 'ఆర్డర్ ఇవ్వండి', hi: 'ऑर्डर दें' },
  sendingToKitchen: { en: 'Sending to the kitchen…', te: 'వంటగదికి పంపుతోంది…', hi: 'रसोई को भेजा जा रहा है…' },

  // --- tracking ----------------------------------------------------------
  yourOrders: { en: 'Your orders', te: 'మీ ఆర్డర్లు', hi: 'आपके ऑर्डर' },
  sentToKitchen: { en: 'Sent to the kitchen', te: 'వంటగదికి వెళ్ళింది', hi: 'रसोई को भेजा गया' },
  accepted: { en: 'Accepted', te: 'స్వీకరించారు', hi: 'स्वीकार किया' },
  beingCooked: { en: 'Being cooked', te: 'వండుతున్నారు', hi: 'पक रहा है' },
  readyOnItsWay: { en: 'Ready — on its way', te: 'సిద్ధం — తెస్తున్నారు', hi: 'तैयार — आ रहा है' },
  served: { en: 'Served', te: 'అందించారు', hi: 'परोसा गया' },
  cancelled: { en: 'Cancelled', te: 'రద్దు చేశారు', hi: 'रद्द किया' },
  everythingServed: {
    en: 'Everything has been served',
    te: 'అన్నీ అందించారు',
    hi: 'सब कुछ परोस दिया गया है',
  },
  stillComing: { en: 'still coming', te: 'ఇంకా రావాల్సి ఉంది', hi: 'अभी आना बाकी' },

  trackingReceived: { en: 'Received', te: 'అందింది', hi: 'प्राप्त' },
  trackingPreparing: { en: 'Preparing', te: 'తయారవుతోంది', hi: 'तैयारी' },
  trackingReady: { en: 'Ready', te: 'సిద్ధం', hi: 'तैयार' },
  trackingReceivedMessage: { en: "We've received your order.", te: 'మీ ఆర్డర్ మాకు అందింది.', hi: 'हमें आपका ऑर्डर मिल गया है।' },
  trackingAcceptedMessage: { en: 'The kitchen has accepted your order.', te: 'వంటగది మీ ఆర్డర్‌ను స్వీకరించింది.', hi: 'रसोई ने आपका ऑर्डर स्वीकार कर लिया है।' },
  trackingPreparingMessage: { en: 'Your food is being prepared', te: 'మీ ఆహారం తయారవుతోంది', hi: 'आपका खाना तैयार हो रहा है' },
  trackingReadyMessage: { en: 'Your food is ready!', te: 'మీ ఆహారం సిద్ధంగా ఉంది!', hi: 'आपका खाना तैयार है!' },
  trackingServedMessage: { en: 'Enjoy your meal!', te: 'మీ భోజనాన్ని ఆస్వాదించండి!', hi: 'अपने भोजन का आनंद लें!' },
  trackingAlmostReady: { en: 'Almost ready! Thank you for your patience.', te: 'దాదాపు సిద్ధం! మీ ఓపికకు ధన్యవాదాలు.', hi: 'लगभग तैयार! आपके धैर्य के लिए धन्यवाद।' },
  trackingReadyAround: { en: 'Ready around {time}', te: 'సుమారు {time}కి సిద్ధం', hi: 'लगभग {time} बजे तैयार' },
  trackingNoEstimate: { en: 'The kitchen is confirming a time.', te: 'వంటగది సమయాన్ని నిర్ధారిస్తోంది.', hi: 'रसोई समय की पुष्टि कर रही है।' },
  trackingRemaining: { en: 'Estimated time remaining', te: 'అంచనా మిగిలిన సమయం', hi: 'अनुमानित शेष समय' },
  trackingPlaced: { en: 'Placed {time}', te: '{time}కి ఆర్డర్ ఇచ్చారు', hi: '{time} पर दिया गया' },
  trackingAdditional: { en: 'Additional order {n}', te: 'అదనపు ఆర్డర్ {n}', hi: 'अतिरिक्त ऑर्डर {n}' },

  // --- the bill -----------------------------------------------------------
  yourBill: { en: 'Your bill', te: 'మీ బిల్లు', hi: 'आपका बिल' },
  billItems: { en: 'Items', te: 'వస్తువులు', hi: 'वस्तुएँ' },
  tax: { en: 'Tax', te: 'పన్ను', hi: 'कर' },
  estimatedTotal: { en: 'Estimated total', te: 'అంచనా మొత్తం', hi: 'अनुमानित कुल' },
  stillToPay: { en: 'Still to pay', te: 'ఇంకా చెల్లించాల్సింది', hi: 'अभी भुगतान बाकी' },
  requestBill: { en: 'Request bill', te: 'బిల్లు అడగండి', hi: 'बिल माँगें' },
  requestingBill: { en: 'Requesting…', te: 'అడుగుతోంది…', hi: 'माँगा जा रहा है…' },
  billRequested: {
    en: 'Bill requested. Someone is preparing it now.',
    te: 'బిల్లు అడిగాం. ఇప్పుడు సిద్ధం చేస్తున్నారు.',
    hi: 'बिल माँग लिया गया है। अभी तैयार किया जा रहा है।',
  },
  billReady: {
    en: 'Your bill is ready. Your server is on their way to settle it.',
    te: 'మీ బిల్లు సిద్ధం. సర్వర్ దాన్ని తీసుకుని వస్తున్నారు.',
    hi: 'आपका बिल तैयार है। आपका सर्वर उसे लेकर आ रहा है।',
  },
  orderSomethingFirst: {
    en: 'Order something first.',
    te: 'ముందు ఏదైనా ఆర్డర్ చేయండి.',
    hi: 'पहले कुछ ऑर्डर करें।',
  },
  stillToBeServed: {
    en: 'still to be served',
    te: 'ఇంకా అందించాల్సినవి',
    hi: 'अभी परोसा जाना बाकी',
  },

  // --- paying --------------------------------------------------------------
  payByUpi: { en: 'Pay by UPI', te: 'UPI తో చెల్లించండి', hi: 'UPI से भुगतान करें' },
  payCash: { en: 'Pay cash', te: 'నగదుగా చెల్లించండి', hi: 'नकद भुगतान करें' },
  openUpiApp: { en: 'Open your UPI app', te: 'మీ UPI యాప్ తెరవండి', hi: 'अपना UPI ऐप खोलें' },
  amountFixed: {
    en: 'The amount is fixed and cannot be edited in your app.',
    te: 'మొత్తం స్థిరం; మీ యాప్‌లో మార్చలేరు.',
    hi: 'राशि तय है और आपके ऐप में बदली नहीं जा सकती।',
  },
  enterUtr: {
    en: 'Paid already? Enter the UPI reference (UTR) from your app',
    te: 'ఇప్పటికే చెల్లించారా? మీ యాప్‌లోని UPI రిఫరెన్స్ (UTR) ఇవ్వండి',
    hi: 'पहले ही भुगतान कर दिया? अपने ऐप से UPI रेफ़रेंस (UTR) डालें',
  },
  checkingPayment: { en: 'Checking your payment', te: 'మీ చెల్లింపు చూస్తున్నాం', hi: 'आपका भुगतान जाँचा जा रहा है' },
  paidInFull: { en: 'Paid in full. Thank you.', te: 'పూర్తిగా చెల్లించారు. ధన్యవాదాలు.', hi: 'पूरा भुगतान हो गया। धन्यवाद।' },
  receiptOnItsWay: { en: 'Your receipt is on its way.', te: 'మీ రసీదు వస్తోంది.', hi: 'आपकी रसीद आ रही है।' },
  paymentNotConfirmed: {
    en: 'A payment could not be confirmed',
    te: 'ఒక చెల్లింపు నిర్ధారణ కాలేదు',
    hi: 'एक भुगतान की पुष्टि नहीं हो सकी',
  },
  creditNotFound: {
    en: 'The restaurant could not find the credit.',
    te: 'రెస్టారెంట్‌కు ఆ జమ కనిపించలేదు.',
    hi: 'रेस्टोरेंट को वह जमा नहीं मिली।',
  },
  sending: { en: 'Sending…', te: 'పంపుతోంది…', hi: 'भेजा जा रहा है…' },
  tellingThem: { en: 'Telling them…', te: 'చెబుతోంది…', hi: 'बताया जा रहा है…' },
  preparing: { en: 'Preparing…', te: 'సిద్ధం చేస్తోంది…', hi: 'तैयार किया जा रहा है…' },

  // --- calling a waiter -----------------------------------------------------
  callWaiter: { en: 'Call waiter', te: 'సర్వర్‌ను పిలవండి', hi: 'वेटर को बुलाएँ' },
  askForSomething: { en: 'Ask for something', te: 'ఏదైనా అడగండి', hi: 'कुछ माँगें' },
  askedFor: { en: 'Asked for', te: 'అడిగినవి', hi: 'माँगा गया' },
  asking: { en: 'Asking…', te: 'అడుగుతోంది…', hi: 'माँगा जा रहा है…' },
  anythingToAdd: {
    en: 'Anything to add? (optional)',
    te: 'ఇంకేమైనా చెప్పాలా? (తప్పనిసరి కాదు)',
    hi: 'कुछ और जोड़ना है? (वैकल्पिक)',
  },
  sent: { en: 'Sent', te: 'పంపాం', hi: 'भेजा गया' },
  onTheWay: { en: 'On the way', te: 'వస్తున్నారు', hi: 'आ रहे हैं' },
  escalated: { en: 'Escalated to the manager', te: 'మేనేజర్‌కు తెలియజేశాం', hi: 'मैनेजर तक पहुँचाया गया' },
  noRequestTypes: {
    en: 'This restaurant has not set up table requests. Please catch your server’s eye.',
    te: 'ఈ రెస్టారెంట్ టేబుల్ అభ్యర్థనలు సిద్ధం చేయలేదు. సర్వర్ దృష్టిని ఆకర్షించండి.',
    hi: 'इस रेस्टोरेंट ने टेबल अनुरोध सेट नहीं किए हैं। कृपया अपने सर्वर का ध्यान खींचें।',
  },

  // --- when things go wrong --------------------------------------------------
  cannotReach: {
    en: 'Could not reach the restaurant. Check your connection.',
    te: 'రెస్టారెంట్‌ను చేరలేకపోయాం. మీ కనెక్షన్ చూసుకోండి.',
    hi: 'रेस्टोरेंट से संपर्क नहीं हो सका। अपना कनेक्शन जाँचें।',
  },
  cannotReachBill: {
    en: 'Could not reach the restaurant. Please ask your server for the bill.',
    te: 'రెస్టారెంట్‌ను చేరలేకపోయాం. బిల్లు కోసం సర్వర్‌ను అడగండి.',
    hi: 'रेस्टोरेंट से संपर्क नहीं हो सका। बिल के लिए अपने सर्वर से कहें।',
  },
  cannotReachService: {
    en: 'Could not reach the restaurant. Please catch your server’s eye.',
    te: 'రెస్టారెంట్‌ను చేరలేకపోయాం. సర్వర్ దృష్టిని ఆకర్షించండి.',
    hi: 'रेस्टोरेंट से संपर्क नहीं हो सका। कृपया अपने सर्वर का ध्यान खींचें।',
  },
  orderFailed: {
    en: 'The order could not be placed. Nothing has been sent to the kitchen — please try again.',
    te: 'ఆర్డర్ ఇవ్వలేకపోయాం. వంటగదికి ఏమీ వెళ్ళలేదు — మళ్ళీ ప్రయత్నించండి.',
    hi: 'ऑर्डर नहीं दिया जा सका। रसोई को कुछ नहीं भेजा गया — कृपया फिर कोशिश करें।',
  },
  paymentStartFailed: {
    en: 'Could not start the payment. Please ask your server.',
    te: 'చెల్లింపు మొదలుపెట్టలేకపోయాం. సర్వర్‌ను అడగండి.',
    hi: 'भुगतान शुरू नहीं हो सका। कृपया अपने सर्वर से कहें।',
  },
  referenceFailed: {
    en: 'Could not send your reference. Show your UPI app to your server instead.',
    te: 'మీ రిఫరెన్స్ పంపలేకపోయాం. బదులుగా మీ UPI యాప్ సర్వర్‌కు చూపించండి.',
    hi: 'आपका रेफ़रेंस नहीं भेजा जा सका। इसके बजाय अपना UPI ऐप सर्वर को दिखाएँ।',
  },
  counterFailed: {
    en: 'Could not tell the counter. Please ask your server.',
    te: 'కౌంటర్‌కు చెప్పలేకపోయాం. సర్వర్‌ను అడగండి.',
    hi: 'काउंटर को नहीं बताया जा सका। कृपया अपने सर्वर से कहें।',
  },

  // --- when ordering is blocked ------------------------------------------------
  locationNeeded: {
    en: 'Location access is needed to order',
    te: 'ఆర్డర్ చేయడానికి లొకేషన్ అనుమతి కావాలి',
    hi: 'ऑर्डर करने के लिए लोकेशन की अनुमति चाहिए',
  },
  outsideRestaurant: {
    en: 'You are outside the restaurant, so this order was not placed. Please order from your table.',
    te: 'మీరు రెస్టారెంట్ బయట ఉన్నారు, కాబట్టి ఆర్డర్ వెళ్ళలేదు. మీ టేబుల్ నుంచే ఆర్డర్ చేయండి.',
    hi: 'आप रेस्टोरेंट के बाहर हैं, इसलिए यह ऑर्डर नहीं गया। कृपया अपनी टेबल से ऑर्डर करें।',
  },
  locationUnavailable: {
    en: 'This device cannot report its location, so ordering is unavailable. Please ask your server.',
    te: 'ఈ ఫోన్ లొకేషన్ చెప్పలేకపోతోంది, కాబట్టి ఆర్డర్ చేయలేరు. సర్వర్‌ను అడగండి.',
    hi: 'यह डिवाइस अपनी लोकेशन नहीं बता पा रहा, इसलिए ऑर्डर नहीं किया जा सकता। कृपया अपने सर्वर से कहें।',
  },
  locationRejected: {
    en: 'This order could not be placed from your current location.',
    te: 'మీరు ఇప్పుడున్న చోటి నుంచి ఈ ఆర్డర్ ఇవ్వలేం.',
    hi: 'आपकी मौजूदा जगह से यह ऑर्डर नहीं दिया जा सका।',
  },
  orderingPaused: {
    en: 'Ordering is paused — please ask your server.',
    te: 'ఆర్డర్లు తాత్కాలికంగా ఆపారు — సర్వర్‌ను అడగండి.',
    hi: 'ऑर्डर फ़िलहाल रोके गए हैं — कृपया अपने सर्वर से कहें।',
  },
  orderingUnavailableTable: {
    en: 'Ordering is not available at this table — please ask your server.',
    te: 'ఈ టేబుల్ నుంచి ఆర్డర్ చేయలేరు — సర్వర్‌ను అడగండి.',
    hi: 'इस टेबल से ऑर्डर नहीं किया जा सकता — कृपया अपने सर्वर से कहें।',
  },
  orderingUnavailableRestaurant: {
    en: 'Ordering is unavailable at this restaurant right now.',
    te: 'ఈ రెస్టారెంట్‌లో ప్రస్తుతం ఆర్డర్ చేయలేరు.',
    hi: 'इस रेस्टोरेंट में अभी ऑर्डर नहीं किया जा सकता।',
  },
  tableClosed: {
    en: 'This table has already been closed. Please ask your server.',
    te: 'ఈ టేబుల్ ఇప్పటికే మూసేశారు. సర్వర్‌ను అడగండి.',
    hi: 'यह टेबल पहले ही बंद कर दी गई है। कृपया अपने सर्वर से कहें।',
  },
  tableUnavailable: {
    en: 'This table is not available for ordering right now.',
    te: 'ఈ టేబుల్ ప్రస్తుతం ఆర్డర్‌కు అందుబాటులో లేదు.',
    hi: 'यह टेबल अभी ऑर्डर के लिए उपलब्ध नहीं है।',
  },
  locationNotPrecise: {
    en: 'Your location is not precise enough to confirm you are here. Move away from a window or try again in a moment.',
    te: 'మీరు ఇక్కడే ఉన్నారని నిర్ధారించడానికి మీ లొకేషన్ సరిపడా ఖచ్చితంగా లేదు. కిటికీ నుంచి పక్కకు జరిగి లేదా కాసేపటి తర్వాత ప్రయత్నించండి.',
    hi: 'यह पक्का करने के लिए कि आप यहीं हैं, आपकी लोकेशन पर्याप्त सटीक नहीं है। खिड़की से हटकर खड़े हों या थोड़ी देर बाद कोशिश करें।',
  },
  locationNotRead: {
    en: 'Your location could not be read, so this order was not placed. Enable location for this site and try again.',
    te: 'మీ లొకేషన్ చదవలేకపోయాం, కాబట్టి ఈ ఆర్డర్ వెళ్ళలేదు. ఈ సైట్‌కు లొకేషన్ అనుమతి ఇచ్చి మళ్ళీ ప్రయత్నించండి.',
    hi: 'आपकी लोकेशन नहीं पढ़ी जा सकी, इसलिए यह ऑर्डर नहीं गया। इस साइट के लिए लोकेशन चालू करें और फिर कोशिश करें।',
  },
  removeAndRetry: {
    en: 'Remove it from your order and try again.',
    te: 'దాన్ని మీ ఆర్డర్ నుంచి తీసేసి మళ్ళీ ప్రయత్నించండి.',
    hi: 'इसे अपने ऑर्डर से हटाकर फिर कोशिश करें।',
  },
  retryPlaceOrder: {
    en: 'Could not reach the restaurant. Tap Place order again — if the first one did get through, it will not be ordered twice.',
    te: 'రెస్టారెంట్‌ను చేరలేకపోయాం. మళ్ళీ "ఆర్డర్ ఇవ్వండి" నొక్కండి — మొదటిది వెళ్ళి ఉంటే రెండుసార్లు ఆర్డర్ కాదు.',
    hi: 'रेस्टोरेंट से संपर्क नहीं हो सका। "ऑर्डर दें" फिर दबाएँ — अगर पहला पहुँच गया था, तो दो बार ऑर्डर नहीं होगा।',
  },
  locationNeededSettings: {
    en: 'Location access is needed to order. Enable it for this site in your browser settings, then try again.',
    te: 'ఆర్డర్ చేయడానికి లొకేషన్ అనుమతి కావాలి. మీ బ్రౌజర్ సెట్టింగ్స్‌లో ఈ సైట్‌కు దాన్ని ఆన్ చేసి మళ్ళీ ప్రయత్నించండి.',
    hi: 'ऑर्डर करने के लिए लोकेशन की अनुमति चाहिए। अपने ब्राउज़र सेटिंग्स में इस साइट के लिए इसे चालू करें, फिर कोशिश करें।',
  },
  itemStillComing: {
    en: '{n} item still coming',
    te: '{n} వస్తువు ఇంకా రావాలి',
    hi: '{n} वस्तु अभी आनी बाकी',
  },
  itemsStillComing: {
    en: '{n} items still coming',
    te: '{n} వస్తువులు ఇంకా రావాలి',
    hi: '{n} वस्तुएँ अभी आनी बाकी',
  },
  itemsStillToServe: {
    en: '{done} of {total} still to be served.',
    te: '{total}లో {done} ఇంకా అందించాలి.',
    hi: '{total} में से {done} अभी परोसे जाने बाकी हैं।',
  },
  orderNumber: { en: 'Order #{n}', te: 'ఆర్డర్ #{n}', hi: 'ऑर्डर #{n}' },
  orderWithKitchen: {
    en: 'Order #{n} is with the kitchen.',
    te: 'ఆర్డర్ #{n} వంటగదికి చేరింది.',
    hi: 'ऑर्डर #{n} रसोई के पास है।',
  },
  orderAlreadyPlaced: {
    en: 'Order #{n} was already placed — nothing was ordered twice.',
    te: 'ఆర్డర్ #{n} ఇప్పటికే ఇవ్వబడింది — ఏదీ రెండుసార్లు ఆర్డర్ కాలేదు.',
    hi: 'ऑर्डर #{n} पहले ही दिया जा चुका है — कुछ भी दो बार ऑर्डर नहीं हुआ।',
  },
  locationDeniedBody: {
    en: 'Orders can only be placed from inside the restaurant. Enable location for this site in your browser settings, then tap Place order again.',
    te: 'రెస్టారెంట్ లోపలి నుంచే ఆర్డర్ ఇవ్వగలరు. మీ బ్రౌజర్ సెట్టింగ్స్‌లో ఈ సైట్‌కు లొకేషన్ ఆన్ చేసి, మళ్ళీ "ఆర్డర్ ఇవ్వండి" నొక్కండి.',
    hi: 'ऑर्डर सिर्फ़ रेस्टोरेंट के अंदर से ही दिया जा सकता है। अपने ब्राउज़र सेटिंग्स में इस साइट के लिए लोकेशन चालू करें, फिर "ऑर्डर दें" दबाएँ।',
  },
  outsideByDistance: {
    en: 'You appear to be about {distance} away. Browse the menu freely — ordering opens when you are at the restaurant.',
    te: 'మీరు సుమారు {distance} దూరంలో ఉన్నట్టున్నారు. మెనూ హాయిగా చూడండి — రెస్టారెంట్‌కు వచ్చాక ఆర్డర్ చేయవచ్చు.',
    hi: 'आप लगभग {distance} दूर लग रहे हैं। मेन्यू आराम से देखें — रेस्टोरेंट पहुँचने पर ऑर्डर करना खुल जाएगा।',
  },
  // The upsell. suggest_upsell (0056) returns these keys, never a sentence.
  upsellTitle: {
    en: 'Anything else?',
    te: 'ఇంకేమైనా కావాలా?',
    hi: 'और कुछ?',
  },
  upsellSkip: { en: 'No thanks', te: 'వద్దు, ధన్యవాదాలు', hi: 'नहीं, धन्यवाद' },
  upsellPairs: {
    en: 'Often ordered with this',
    te: 'దీంతో పాటు తరచూ తీసుకుంటారు',
    hi: 'अक्सर इसके साथ मँगाया जाता है',
  },
  upsellDrink: { en: 'Something to drink', te: 'తాగడానికి ఏదైనా', hi: 'पीने के लिए कुछ' },
  upsellWithCurry: {
    en: 'Goes with your curry',
    te: 'మీ కూరతో బాగుంటుంది',
    hi: 'आपकी सब्ज़ी के साथ अच्छा लगेगा',
  },
  upsellToFinish: { en: 'To finish', te: 'చివరగా', hi: 'अंत में' },
  upsellPopular: { en: 'Popular here', te: 'ఇక్కడ బాగా ఇష్టపడతారు', hi: 'यहाँ लोकप्रिय' },
  upsellMightLike: { en: 'You might like', te: 'మీకు నచ్చవచ్చు', hi: 'आपको पसंद आ सकता है' },
  codeNotActive: { en: 'This code is not active', te: 'ఈ కోడ్ పనిచేయడం లేదు', hi: 'यह कोड सक्रिय नहीं है' },
  codeNotActiveBody: {
    en: 'The QR code on this table is not currently in use. Please ask a member of staff.',
    te: 'ఈ టేబుల్ మీద ఉన్న QR కోడ్ ప్రస్తుతం వాడుకలో లేదు. సిబ్బందిని అడగండి.',
    hi: 'इस टेबल का QR कोड अभी इस्तेमाल में नहीं है। कृपया किसी स्टाफ़ सदस्य से कहें।',
  },

  // --- the welcome screen ----------------------------------------------
  welcomeToTable: {
    en: 'Welcome to table {table}',
    te: 'టేబుల్ {table} కి స్వాగతం',
    hi: 'टेबल {table} में आपका स्वागत है',
  },
  // Shown only when the restaurant has written no welcome message of its
  // own. Theirs always wins — this is the floor, not the default.
  welcomeBlurb: {
    en: 'Order from your phone and we bring it to your table. Pay at the end, here or at the counter.',
    te: 'మీ ఫోన్ నుండే ఆర్డర్ ఇవ్వండి, మేము టేబుల్ దగ్గరకే తెస్తాము. చివర్లో ఇక్కడే లేదా కౌంటర్‌లో చెల్లించండి.',
    hi: 'अपने फ़ोन से ऑर्डर दें, हम टेबल पर ले आएँगे। अंत में यहीं या काउंटर पर भुगतान करें।',
  },
  openFromTo: {
    en: 'Open {open} to {close}',
    te: '{open} నుండి {close} వరకు',
    hi: '{open} से {close} तक खुला',
  },
  closedNow: { en: 'Closed right now', te: 'ప్రస్తుతం మూసి ఉంది', hi: 'अभी बंद है' },
  // Its opposite, for the tag on the band. The reference says "Open now";
  // the other two say the same in the register the rest of this file uses.
  openNow: { en: 'Open now', te: 'ఇప్పుడు తెరిచి ఉంది', hi: 'अभी खुला है' },
  closedToday: { en: 'Closed today', te: 'ఈ రోజు సెలవు', hi: 'आज बंद' },
  hours: { en: 'Hours', te: 'వేళలు', hi: 'समय' },
  phone: { en: 'Phone', te: 'ఫోను', hi: 'फ़ोन' },
  address: { en: 'Address', te: 'చిరునామా', hi: 'पता' },
  // Spoken aloud in place of the drawn band, for anyone whose phone reads
  // the screen to them. It describes the picture, not the restaurant.
  bannerAlt: {
    en: 'Illustration of a steaming pot under hanging lamps',
    te: 'వేలాడే దీపాల కింద ఆవిరి వస్తున్న గిన్నె బొమ్మ',
    hi: 'लटकते दीपों के नीचे भाप उठते बर्तन का चित्र',
  },
  viewMenu: { en: 'View menu', te: 'మెనూ చూడండి', hi: 'मेन्यू देखें' },
  orScanToPay: { en: 'Or scan this from another phone', te: 'లేదా ఈ కోడ్‌ను వేరే ఫోన్‌తో స్కాన్ చేయండి', hi: 'या इसे दूसरे फ़ोन से स्कैन करें' },
  ratingsCount: { en: '{count} ratings', te: '{count} రేటింగులు', hi: '{count} रेटिंग' },
  choosePortion: { en: 'Choose a portion', te: 'పరిమాణం ఎంచుకోండి', hi: 'मात्रा चुनिए' },
  howMany: { en: 'How many', te: 'ఎన్ని', hi: 'कितने' },
  closedForOrders: {
    en: 'The kitchen is closed just now. The menu is here to browse.',
    te: 'ప్రస్తుతం వంటగది మూసి ఉంది. మెనూ చూడవచ్చు.',
    hi: 'अभी रसोई बंद है। मेन्यू देख सकते हैं।',
  },
  // The only two popups the app raises, and only to a guest. Accepted,
  // preparing and served used to have their own; they were taken out
  // because four interruptions for one dish is three too many, and the
  // order lines already say all four states to anyone who looks.
  popupDishReady: {
    en: '{name} is ready!',
    te: '{name} సిద్ధం!',
    hi: '{name} तैयार है!',
  },
  popupManyReady: {
    en: '{count} dishes are ready!',
    te: '{count} వంటకాలు సిద్ధం!',
    hi: '{count} व्यंजन तैयार हैं!',
  },
  nothingOrderedYet: {
    en: 'Nothing ordered yet. Open the menu and we will bring it over.',
    te: 'ఇంకా ఏమీ ఆర్డర్ చేయలేదు. మెనూ తెరవండి, మేము తెచ్చిపెడతాం.',
    hi: 'अभी कुछ ऑर्डर नहीं किया। मेन्यू खोलिए, हम ले आएंगे।',
  },
  menuTab: { en: 'Menu', te: 'మెనూ', hi: 'मेन्यू' },
  trackMyOrders: { en: 'Track my orders', te: 'నా ఆర్డర్లు చూడండి', hi: 'मेरे ऑर्डर देखें' },
} as const satisfies Record<string, Phrase>;

export type GuestStringKey = keyof typeof STRINGS;

/**
 * One string, in the guest's language.
 *
 * Falls back to English for a locale this table does not carry, which
 * cannot happen through `GuestLocale` but can through a stored preference
 * from an older version of this app.
 */
export function guestText(locale: GuestLocale, key: GuestStringKey): string {
  const phrase = STRINGS[key] as Phrase;
  return phrase[locale] ?? phrase.en;
}

/**
 * A string with numbers in it.
 *
 * Phrases like "2 of 5 still to be served" cannot be assembled from
 * fragments: Telugu puts the total first and Hindi needs a postposition
 * between them, so concatenating a translated "of" with two numbers gives
 * nonsense in two of three languages. The whole sentence is translated with
 * named holes, and the numbers go into the holes.
 */
export function guestFormat(
  locale: GuestLocale,
  key: GuestStringKey,
  values: Record<string, string | number>,
): string {
  return guestText(locale, key).replace(/\{(\w+)\}/g, (whole, name: string) =>
    name in values ? String(values[name]) : whole,
  );
}

/** A translator bound to one locale, for components that use many strings. */
export function guestTranslator(locale: GuestLocale): (key: GuestStringKey) => string {
  return (key) => guestText(locale, key);
}

/**
 * The restaurant's own text, in the guest's language when the restaurant
 * has supplied one. Never machine translated: an absent translation means
 * the original, which is the restaurant's actual words.
 */
export function localised(
  original: string,
  translations: Record<string, string> | null | undefined,
  locale: GuestLocale,
): string {
  if (locale === 'en') return original;
  const candidate = translations?.[locale];
  return candidate && candidate.trim() ? candidate : original;
}
