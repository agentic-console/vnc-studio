# Third-Party Notices

VNC Studio bundles the following open source components in its published package.

## noVNC 1.7.0

- Source: https://github.com/novnc/noVNC/tree/v1.7.0
- Package: https://www.npmjs.com/package/@novnc/novnc/v/1.7.0
- License: Mozilla Public License 2.0 (https://www.mozilla.org/MPL/2.0/)
- Copyright (C) 2022 The noVNC authors

The noVNC core library is bundled, unmodified, into `media/viewer.js`. Its source code is available at the
links above, as the MPL-2.0 requires. noVNC itself incorporates:

- `core/des.js` - various BSD-style licenses
- `vendor/pako` - MIT License, Copyright (C) 2014-2016 by Vitaly Puzrin

## ws 8.23.4

- Source: https://github.com/websockets/ws
- License: MIT
- Copyright (c) 2011 Einar Otto Stangvik, (c) 2013 Arnout Kazemier and contributors, (c) 2016 Luigi Pinca
  and contributors

Bundled into `dist/extension.js` and `dist/proxyHost.js`.

## MIT License (applies to ws and pako)

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
documentation files (the "Software"), to deal in the Software without restriction, including without
limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the
Software, and to permit persons to whom the Software is furnished to do so, subject to the following
conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions
of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED
TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL
THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF
CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
DEALINGS IN THE SOFTWARE.
