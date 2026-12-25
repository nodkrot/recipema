import React, { useEffect, useRef, useState } from "react";
import PropTypes from "prop-types";
import { ReactCrop } from "react-image-crop";
import Modal from "antd/es/modal";
import message from "antd/es/message";
import Messages from "../messages.json";
import "react-image-crop/dist/ReactCrop.css";

const messages = Messages["ru_RU"];
const FULL_CROP = { unit: "%", x: 0, y: 0, width: 100, height: 100 };
// Photos are scaled down to this before the upload anyway (see `compressImage`), and phones
// can't draw a full-size camera photo on a canvas
const MAX_DIMENSION = 1920;

async function cropFile(image, crop, file) {
  const width = (image.naturalWidth * crop.width) / 100;
  const height = (image.naturalHeight * crop.height) / 100;
  const scale = Math.min(1, MAX_DIMENSION / Math.max(width, height));
  const canvas = document.createElement("canvas");

  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas
    .getContext("2d")
    .drawImage(
      image,
      (image.naturalWidth * crop.x) / 100,
      (image.naturalHeight * crop.y) / 100,
      width,
      height,
      0,
      0,
      canvas.width,
      canvas.height
    );

  const type = file.type === "image/png" ? "image/png" : "image/jpeg";
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, 0.95));
  if (!blob) throw new Error("Unable to crop image");

  return new File([blob], file.name, { type: blob.type });
}

CropModal.propTypes = {
  file: PropTypes.instanceOf(File),
  onCancel: PropTypes.func.isRequired,
  onCrop: PropTypes.func.isRequired
};

export default function CropModal({ file, onCancel, onCrop }) {
  const imageRef = useRef(null);
  const [src, setSrc] = useState(null);
  const [crop, setCrop] = useState(FULL_CROP);

  useEffect(() => {
    if (!file) return undefined;

    const url = URL.createObjectURL(file);
    setSrc(url);
    setCrop(FULL_CROP);

    return () => {
      setSrc(null);
      URL.revokeObjectURL(url);
    };
  }, [file]);

  async function handleOk() {
    const isFull = crop.width > 99.9 && crop.height > 99.9;

    try {
      onCrop(isFull ? file : await cropFile(imageRef.current, crop, file));
    } catch (err) {
      console.error("Error cropping image:", err);
      message.error(messages.notification_failure);
    }
  }

  return (
    <Modal
      title={messages.gallery_crop}
      open={!!file}
      okText={messages.gallery_crop_apply}
      cancelText={messages.gallery_crop_cancel}
      styles={{ body: { textAlign: "center" } }}
      onOk={handleOk}
      onCancel={onCancel}
    >
      {src && (
        <ReactCrop
          crop={crop}
          onChange={(_, percentCrop) => setCrop(percentCrop)}
          minWidth={30}
          minHeight={30}
          keepSelection
        >
          <img ref={imageRef} alt="" src={src} style={{ maxHeight: "60vh" }} />
        </ReactCrop>
      )}
    </Modal>
  );
}
