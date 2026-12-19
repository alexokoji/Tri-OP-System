'use strict';
/* The loading screen has been removed: the app draws straight away. These three names stay so older calls keep working; they do nothing. */
function preShow() {}
function preHide() {}
function preImages() { return Promise.resolve(); }
