// All user-facing text lives here. Draft copy, for the user to revise.
export const COPY = {
  pageTitle: 'AirVenture 2026: Flights over Oshkosh',
  loading: 'Loading flights…',
  loadError: 'The flight data couldn’t be loaded. Try refreshing the page.',
  byline: 'Peter Atwood, 2026',     // above the data credit
  dataCredit: 'Data: adsb.lol, USGS, Copernicus Sentinel-2, © OpenStreetMap contributors, US Census Bureau',
  // Accessible labels for controls
  playLabel: 'Play',
  pauseLabel: 'Pause',
  speedLabel: 'Playback speed',
  slowerLabel: 'Slower',
  fasterLabel: 'Faster',
  timelineLabel: 'Time',
  zoomToEventLabel: 'Zoom to Wittman Regional Airport',
  closeLabel: 'Close',
  legendLabel: 'Legend',
  // Aircraft search
  searchLabel: 'Search aircraft by tail number or type',
  searchPlaceholder: 'Search tail number or type',
  searchNoResults: 'No matching aircraft',
  // Legend of the aircraft category colours
  legendTitle: 'Aircraft category',
  categoryGroups: {
    singleProp: 'Single-engine propeller',
    multiProp: 'Multi-engine propeller',
    turboprop: 'Turboprop',
    jet: 'Jet',
    helicopter: 'Helicopter',
    other: 'Other or unknown',
  },
  // Aircraft panel (shown when an aircraft is clicked)
  aircraftType: 'Type:',
  aircraftOperator: 'Owner:',
  aircraftCategory: 'Category:',
  // Category text, built from the ICAO type class (e.g. L2J): "Twin-engine jet",
  // "Single-engine propeller amphibian", "Twin-engine helicopter"
  category: {
    engines: { 1: 'Single-engine', 2: 'Twin-engine', 3: 'Three-engine', 4: 'Four-engine' },
    power: { P: 'propeller', T: 'turboprop', J: 'jet', E: 'electric' },
    amphibian: 'amphibian',
    seaplane: 'seaplane',
    helicopter: 'helicopter',
    gyroplane: 'Gyroplane',
    tiltrotor: 'Tiltrotor',
    airship: 'Airship',
  },
  aircraftAltitude: 'alt:',
  aircraftSpeed: 'speed:',
  aircraftHeading: 'heading:',
  // Notice shown on phones (src/phoneNotice.js), before the info window
  phoneNoticeTitle: 'Best on a bigger screen',
  phoneNoticeMessage: 'This map isn’t optimized for phone screens, so some controls may be hard to use and details hard to read. For the best experience, open it on a tablet or desktop computer.',
  phoneNoticeContinue: 'Continue anyway',
  // Info window, shown on load and from the info button
  infoLabel: 'About this map',
  infoTitle: 'AirVenture 2026: Flights over Oshkosh',
  infoContext: 'Every July, EAA AirVenture turns Wittman Regional Airport in Oshkosh, Wisconsin, into one of the busiest airports in the world, as thousands of pilots fly in for a week of aircraft, airshows and camping under the wing. This map replays the tracked flights to and from Oshkosh between July 17 and 27, 2026, from the arrival rush through show week and the departures home.',
  infoSteps: [
    'Drag to pan, and scroll or pinch to zoom. When zoomed in, right-drag or twist two fingers to turn the view.',
    'Press play or drag the timeline to move through the days; − and + change the playback speed.',
    'Point at an aircraft to highlight it, and click it to see its tail number, type, owner, altitude, speed and heading.',
    'Aircraft are coloured by category; the legend button shows or hides what the colours mean.',
    'Press the airport button to zoom in to Wittman Regional Airport.',
  ],
  infoClose: 'Start exploring',
};
