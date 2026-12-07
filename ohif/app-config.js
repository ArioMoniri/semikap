/**
 * TAMIAS configuration for the embedded OHIF viewer (replaces OHIF's
 * app-config.js; copied to /ohif/app-config.js by scripts/vendor-ohif.mjs).
 *
 * OHIF runs inside a same-origin iframe at /ohif/ and is driven by the TAMIAS
 * shell through src/lib/ohif/bridge.ts. Data never leaves the device:
 *   - local DICOM / NIfTI / NRRD are converted in the shell and handed to OHIF
 *     as a DICOM-JSON manifest whose instance URLs are same-origin blob: URLs
 *     (data source "dicomjson");
 *   - the only remote host is the public IDC DICOMweb proxy (data source
 *     "idc"), used only when the user opens an IDC study.
 * No study list, no telemetry, no dynamic config, no ?customization= loading.
 */
/** @type {AppTypes.Config} */
window.config = {
  name: 'tamias',
  routerBasename: '/ohif',
  extensions: [],
  modes: [],
  showStudyList: false,
  // The TAMIAS shell shows the open study; OHIF's patient button in the
  // header would repeat it.
  showPatientInfo: 'disabled',
  // Plain "TAMIAS" wordmark instead of the OHIF logo (styled by
  // tamias-theme.css; React is OHIF's, passed in).
  whiteLabeling: {
    createLogoComponentFn: (React) => React.createElement('span', { className: 'tamias-wordmark' }, 'TAMIAS'),
  },
  // Research tool: TAMIAS shows its own RUO notice; OHIF's modal would block
  // the embedded viewer on first load.
  investigationalUseDialog: { option: 'never' },
  disableConfirmationPrompts: true,
  measurementTrackingMode: 'simplified',
  maxNumberOfWebWorkers: 3,
  showWarningMessageForCrossOrigin: false,
  showCPUFallbackMessage: true,
  showLoadingIndicator: true,
  strictZSpacingForVolumeViewport: true,
  groupEnabledModesFirst: true,
  allowMultiSelectExport: false,
  maxNumRequests: {
    interaction: 100,
    thumbnail: 5,
    prefetch: 10,
  },
  showErrorDetails: 'always',
  defaultDataSourceName: 'dicomjson',
  dataSources: [
    {
      // Local studies prepared by the TAMIAS shell (blob: URLs, in memory).
      namespace: '@ohif/extension-default.dataSourcesModule.dicomjson',
      sourceName: 'dicomjson',
      configuration: {
        friendlyName: 'Local files (TAMIAS)',
        name: 'json',
      },
    },
    {
      // OHIF's own "drop files" route (/ohif/local). Files stay in memory.
      namespace: '@ohif/extension-default.dataSourcesModule.dicomlocal',
      sourceName: 'dicomlocal',
      configuration: {
        friendlyName: 'Local DICOM files',
      },
    },
    {
      // NCI Imaging Data Commons public DICOMweb proxy (read-only, no login).
      namespace: '@ohif/extension-default.dataSourcesModule.dicomweb',
      sourceName: 'idc',
      configuration: {
        friendlyName: 'NCI Imaging Data Commons',
        name: 'idc',
        qidoRoot:
          'https://proxy.imaging.datacommons.cancer.gov/current/viewer-only-no-downloads-see-tinyurl-dot-com-slash-3j3d9jyp/dicomWeb',
        wadoRoot:
          'https://proxy.imaging.datacommons.cancer.gov/current/viewer-only-no-downloads-see-tinyurl-dot-com-slash-3j3d9jyp/dicomWeb',
        wadoUriRoot:
          'https://proxy.imaging.datacommons.cancer.gov/current/viewer-only-no-downloads-see-tinyurl-dot-com-slash-3j3d9jyp/dicomWeb',
        qidoSupportsIncludeField: false,
        imageRendering: 'wadors',
        thumbnailRendering: 'wadors',
        enableStudyLazyLoad: true,
        supportsFuzzyMatching: false,
        supportsWildcard: false,
        supportsReject: false,
        supportsStow: false,
        singlepart: 'bulkdata,video,pdf',
        bulkDataURI: { enabled: true },
        omitQuotationForMultipartRequest: true,
      },
    },
  ],
  // Measurement tools inside segmentation mode (OHIF 3.13 `mode` phase
  // customization, applied on every enter of the segmentation route). TAMIAS
  // reads Probe / ArrowAnnotate points and RectangleROI / EllipticalROI boxes
  // as SAM prompts, so they must be usable without switching modes (a mode
  // switch re-creates the viewer and drops unsaved labelmaps).
  //   - toolGroupAdditions: add the `cornerstone.annotationTools` pack to the
  //     2D tool groups the segmentation mode creates;
  //   - toolbarSections: put a "Measurement tools" group first on the primary
  //     bar (the remaining ids are the mode's own primary bar, unchanged).
  // Start with the Studies (thumbnail) panel collapsed: TAMIAS opens one
  // series at a time and the viewport needs the width (immutability-helper
  // commands applied to the mode instance by modeFactory).
  modesConfiguration: {
    '@ohif/mode-segmentation': {
      routes: { 0: { layoutInstance: { props: { leftPanelClosed: { $set: true } } } } },
    },
  },
  customizationService: {
    mode: {
      segmentation: {
        toolGroupAdditions: {
          default: { $push: [{ $reference: 'cornerstone.annotationTools' }] },
          mpr: { $push: [{ $reference: 'cornerstone.annotationTools' }] },
        },
        toolbarSections: {
          $push: [
            {
              primary: [
                'MeasurementTools',
                'WindowLevel',
                'Pan',
                'Zoom',
                'TrackballRotate',
                'Capture',
                'Layout',
                'Crosshairs',
                'MoreTools',
              ],
              MeasurementTools: [
                'Probe',
                'RectangleROI',
                'EllipticalROI',
                'ArrowAnnotate',
                'Length',
                'Bidirectional',
                'CircleROI',
              ],
            },
          ],
        },
      },
    },
  },
  httpErrorHandler: (error) => {
    // 429 = IDC proxy daily quota. Surface it in the console; the TAMIAS shell
    // shows its own message. Never navigate away.
    console.warn('OHIF data source HTTP error', error && error.status);
  },
};
