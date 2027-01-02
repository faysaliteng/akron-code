'use strict';
/**
 * Does a button of a program for calls start a call with a picture? In the languages in which these programs are used; nobody is to be called by video who was to be called. "FaceTime" alone is one; "FaceTime Audio" is none.
 */
const VIDEO = /vid[eé]o|vídeo|wideo|видео|відео|відэа|бейне|(?<!\p{L})(?:görüntü|gorunt)|εικονοκλήση|βιντεο|βίντεο|וידאו|וידיאו|ভিডি[ওয়]|वीडियो|विडियो|व्हिडिओ|ਵੀਡੀਓ|વિડિ?યો|વીડિયો|வீடியோ|వీడియో|ವೀಡಿಯೊ|വീഡിയോ|ویڈیو|ویدیو|ویدئو|تصویری|فيديو|مرئي|视频|視頻|視訊|影像|ビデオ|テレビ電話|영상|화상|비디오|วิดีโอ|hình|(?<!\p{L})(?:kamera|camera|webcam)(?!\p{L})|^\W*face ?time(?: call)?\W*$/iu;
const video = (label) => VIDEO.test(String(label || '').normalize('NFC'));
module.exports = { video };
